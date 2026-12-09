package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

func (s *Server) desktopPresence(w http.ResponseWriter, r *http.Request) {
	id := normalizeUUID(r.Header.Get("X-Device-Id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "invalid device id")
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	if !s.hub.joinDesktopPresence(id, conn) {
		return
	}
	defer s.hub.leaveDesktopPresence(id, conn)

	// Only WebSocket control frames are needed. CloseRead processes pongs and
	// signals a closed connection without keeping the HTTP request alive.
	conn.SetReadLimit(1024)
	ctx := conn.CloseRead(context.Background())
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := conn.Ping(pingCtx)
		cancel()
		if err != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (h *hub) joinDesktopPresence(id string, conn *websocket.Conn) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing {
		return false
	}
	if h.desktopClients[id] == nil {
		h.desktopClients[id] = make(map[*websocket.Conn]struct{})
	}
	h.desktopClients[id][conn] = struct{}{}
	h.wg.Add(1)
	return true
}

func (h *hub) leaveDesktopPresence(id string, conn *websocket.Conn) {
	defer h.wg.Done()
	h.mu.Lock()
	defer h.mu.Unlock()
	connections := h.desktopClients[id]
	delete(connections, conn)
	if len(connections) == 0 {
		delete(h.desktopClients, id)
	}
}

func (h *hub) desktopOnlineCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.desktopClients)
}
