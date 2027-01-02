package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/netip"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	maxChatConnections  = 512
	maxChatPerUser      = 6
	maxChatPerSource    = 64
	chatSendQueueSize   = 64
	chatPingInterval    = 20 * time.Second
	chatWriteTimeout    = 10 * time.Second
)

type chatClient struct {
	userID int64
	roomID string
	source netip.Addr
	conn   *websocket.Conn
	send   chan []byte
	closed bool
}

type chatHub struct {
	mu           sync.Mutex
	wg           sync.WaitGroup
	closing      bool
	total        int
	rooms        map[string]map[*chatClient]struct{}
	userCounts   map[string]map[int64]int
	sourceCounts map[netip.Addr]int
}

func newChatHub() *chatHub {
	return &chatHub{
		rooms:        make(map[string]map[*chatClient]struct{}),
		userCounts:   make(map[string]map[int64]int),
		sourceCounts: make(map[netip.Addr]int),
	}
}

func (h *chatHub) reserve(c *chatClient) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing || h.total >= maxChatConnections {
		return http.StatusServiceUnavailable
	}
	if h.sourceCounts[c.source] >= maxChatPerSource {
		return http.StatusTooManyRequests
	}
	if h.userCounts[c.roomID][c.userID] >= maxChatPerUser {
		return http.StatusTooManyRequests
	}
	if h.rooms[c.roomID] == nil {
		h.rooms[c.roomID] = make(map[*chatClient]struct{})
	}
	if h.userCounts[c.roomID] == nil {
		h.userCounts[c.roomID] = make(map[int64]int)
	}
	h.rooms[c.roomID][c] = struct{}{}
	h.userCounts[c.roomID][c.userID]++
	h.sourceCounts[c.source]++
	h.total++
	h.wg.Add(1)
	return 0
}

// attach binds the accepted websocket and reports whether this user became newly visible in the room.
func (h *chatHub) attach(c *chatClient, conn *websocket.Conn) (ok bool, onlineCount int, changed bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing {
		return false, 0, false
	}
	c.conn = conn
	count := len(h.userCounts[c.roomID])
	return true, count, h.userCounts[c.roomID][c.userID] == 1
}

func (h *chatHub) leave(c *chatClient) (onlineCount int, changed bool) {
	defer h.wg.Done()
	h.mu.Lock()
	defer h.mu.Unlock()
	if room := h.rooms[c.roomID]; room != nil {
		if _, exists := room[c]; exists {
			delete(room, c)
			if len(room) == 0 {
				delete(h.rooms, c.roomID)
			}
			h.total--
			if h.sourceCounts[c.source] <= 1 {
				delete(h.sourceCounts, c.source)
			} else {
				h.sourceCounts[c.source]--
			}
			if users := h.userCounts[c.roomID]; users != nil {
				if users[c.userID] <= 1 {
					delete(users, c.userID)
					changed = true
					if len(users) == 0 {
						delete(h.userCounts, c.roomID)
					}
				} else {
					users[c.userID]--
				}
			}
		}
	}
	if !c.closed {
		c.closed = true
		close(c.send)
	}
	return len(h.userCounts[c.roomID]), changed
}

func (h *chatHub) onlineUsers(roomID string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.userCounts[roomID])
}

func (h *chatHub) onlineUserIDs(roomID string) []int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	users := h.userCounts[roomID]
	if len(users) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(users))
	for id := range users {
		ids = append(ids, id)
	}
	return ids
}

// broadcast serializes event once and fans it out non-blockingly to every client in roomID.
// Slow clients whose send buffer is full are disconnected outside the lock so they never stall others.
func (h *chatHub) broadcast(roomID string, event any) {
	payload, err := json.Marshal(event)
	if err != nil {
		return
	}
	h.mu.Lock()
	var slow []*websocket.Conn
	for c := range h.rooms[roomID] {
		if c.closed || c.conn == nil {
			continue
		}
		select {
		case c.send <- payload:
		default:
			slow = append(slow, c.conn)
		}
	}
	h.mu.Unlock()
	for _, conn := range slow {
		go conn.CloseNow()
	}
}

func (h *chatHub) disconnectUser(userID int64) int {
	h.mu.Lock()
	var conns []*websocket.Conn
	for _, room := range h.rooms {
		for c := range room {
			if c.userID == userID && c.conn != nil {
				conns = append(conns, c.conn)
			}
		}
	}
	h.mu.Unlock()
	for _, conn := range conns {
		go conn.Close(websocket.StatusPolicyViolation, "session revoked")
	}
	return len(conns)
}

func (h *chatHub) shutdown() {
	h.mu.Lock()
	h.closing = true
	var conns []*websocket.Conn
	for _, room := range h.rooms {
		for c := range room {
			if c.conn != nil {
				conns = append(conns, c.conn)
			}
		}
	}
	h.mu.Unlock()
	for _, conn := range conns {
		_ = conn.CloseNow()
	}
	h.wg.Wait()
}

func (c *chatClient) writeLoop(ctx context.Context) {
	ticker := time.NewTicker(chatPingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case payload, ok := <-c.send:
			if !ok {
				return
			}
			wctx, cancel := context.WithTimeout(ctx, chatWriteTimeout)
			err := c.conn.Write(wctx, websocket.MessageText, payload)
			cancel()
			if err != nil {
				return
			}
		case <-ticker.C:
			pctx, cancel := context.WithTimeout(ctx, chatWriteTimeout)
			err := c.conn.Ping(pctx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}
