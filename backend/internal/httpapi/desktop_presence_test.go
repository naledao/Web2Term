package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestDesktopPresenceLimitsBeforeUpgrade(t *testing.T) {
	request := func(handler http.Handler, remote string) int {
		r := httptest.NewRequest(http.MethodGet, "/ws/client-presence", nil)
		r.RemoteAddr = remote
		r.Header.Set("X-Device-Id", testDevice)
		r.Header.Set("X-Forwarded-For", "192.0.2.10")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Code
	}

	t.Run("source quota includes pending handshakes and releases failed upgrades", func(t *testing.T) {
		api := &Server{hub: newHub(nil)}
		handler := api.Handler()
		source := desktopPresenceSource("[2001:db8:1234:5678::1]:1000")
		var pending []*desktopPresencePeer
		t.Cleanup(func() {
			for _, p := range pending {
				api.hub.leaveDesktopPresence(p)
			}
		})
		for range maxDesktopPresencePerSource {
			p := &desktopPresencePeer{id: testDesktop, source: source}
			if status := api.hub.reserveDesktopPresence(p); status != 0 {
				t.Fatalf("reserve: %d", status)
			}
			pending = append(pending, p)
		}
		remote := "[2001:db8:1234:5678::2]:2000"
		if status := request(handler, remote); status != http.StatusTooManyRequests {
			t.Fatalf("same IPv6 source network, different device ID and port: got %d", status)
		}
		api.hub.leaveDesktopPresence(pending[len(pending)-1])
		pending = pending[:len(pending)-1]
		for range 2 {
			if status := request(handler, remote); status != http.StatusUpgradeRequired {
				t.Fatalf("failed upgrade must leave capacity for the next request: got %d", status)
			}
		}
	})

	t.Run("global quota spans all sources", func(t *testing.T) {
		api := &Server{hub: newHub(nil)}
		for i := range maxDesktopPresenceConnections {
			p := &desktopPresencePeer{id: testDesktop, source: netip.AddrFrom4([4]byte{198, 18, byte(i >> 8), byte(i)})}
			if status := api.hub.reserveDesktopPresence(p); status != 0 {
				t.Fatalf("reserve: %d", status)
			}
			t.Cleanup(func() { api.hub.leaveDesktopPresence(p) })
		}
		if status := request(api.Handler(), "192.0.2.1:2000"); status != http.StatusServiceUnavailable {
			t.Fatalf("global limit for a new source: got %d", status)
		}
	})
}

func TestDesktopPresenceRequiresFirstPong(t *testing.T) {
	api := &Server{hub: newHub(nil)}
	server := httptest.NewServer(api.Handler())
	t.Cleanup(server.Close)
	t.Cleanup(api.Shutdown)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	pingReceived := make(chan struct{}, 1)
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/ws/client-presence", &websocket.DialOptions{
		HTTPHeader: http.Header{"X-Device-Id": {testDevice}},
		OnPingReceived: func(context.Context, []byte) bool {
			pingReceived <- struct{}{}
			return false
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	conn.CloseRead(ctx)
	select {
	case <-pingReceived:
	case <-ctx.Done():
		t.Fatal("server did not send the first ping")
	}
	if got := api.hub.desktopOnlineCount(); got != 0 {
		t.Fatalf("counted %d devices before the first pong", got)
	}
}
