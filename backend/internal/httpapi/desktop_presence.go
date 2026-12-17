package httpapi

import (
	"context"
	"net/http"
	"net/netip"
	"slices"
	"time"

	"github.com/coder/websocket"
)

const (
	maxDesktopPresenceConnections = 512
	maxDesktopPresencePerSource   = 128
)

type desktopPresencePeer struct {
	id     string
	source netip.Addr
	conn   *websocket.Conn
	online bool
}

func (s *Server) desktopPresence(w http.ResponseWriter, r *http.Request) {
	id := normalizeUUID(r.Header.Get("X-Device-Id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "invalid device id")
		return
	}
	p := &desktopPresencePeer{id: id, source: desktopPresenceSource(r.RemoteAddr)}
	if status := s.hub.reserveDesktopPresence(p); status != 0 {
		writeError(w, status, http.StatusText(status))
		return
	}
	defer s.hub.leaveDesktopPresence(p)

	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	if !s.hub.attachDesktopPresence(p, conn) {
		return
	}

	// CloseRead handles control frames independently of the hijacked HTTP request.
	conn.SetReadLimit(1024)
	ctx := conn.CloseRead(context.Background())
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	if !pingDesktopPresence(ctx, conn) {
		return
	}
	s.hub.markDesktopPresenceOnline(p)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if !pingDesktopPresence(ctx, conn) {
				return
			}
		}
	}
}

func pingDesktopPresence(ctx context.Context, conn *websocket.Conn) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return conn.Ping(ctx) == nil
}

func desktopPresenceSource(remoteAddr string) netip.Addr {
	// Use the TCP peer. Client-supplied forwarding headers cannot change its quota.
	addr, _ := netip.ParseAddrPort(remoteAddr)
	ip := addr.Addr().Unmap()
	if ip.Is6() {
		return netip.PrefixFrom(ip, 64).Masked().Addr()
	}
	return ip
}

func (h *hub) reserveDesktopPresence(p *desktopPresencePeer) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing || len(h.desktopPresence) >= maxDesktopPresenceConnections {
		return http.StatusServiceUnavailable
	}
	if h.desktopPresenceBySource[p.source] >= maxDesktopPresencePerSource {
		return http.StatusTooManyRequests
	}
	h.desktopPresence[p] = struct{}{}
	h.desktopPresenceBySource[p.source]++
	h.wg.Add(1)
	return 0
}

func (h *hub) attachDesktopPresence(p *desktopPresencePeer, conn *websocket.Conn) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing {
		return false
	}
	p.conn = conn
	return true
}

func (h *hub) markDesktopPresenceOnline(p *desktopPresencePeer) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p.online = true
	h.onlineDesktops[p.id]++
}

func (h *hub) leaveDesktopPresence(p *desktopPresencePeer) {
	defer h.wg.Done()
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.desktopPresence, p)
	h.desktopPresenceBySource[p.source]--
	if h.desktopPresenceBySource[p.source] == 0 {
		delete(h.desktopPresenceBySource, p.source)
	}
	if p.online {
		h.onlineDesktops[p.id]--
		if h.onlineDesktops[p.id] == 0 {
			delete(h.onlineDesktops, p.id)
		}
	}
}

func (h *hub) desktopOnlineCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.onlineDesktops)
}

func (h *hub) desktopOnlineSnapshot() (int, []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ids := make([]string, 0, len(h.onlineDesktops))
	for id := range h.onlineDesktops {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return len(ids), ids
}
