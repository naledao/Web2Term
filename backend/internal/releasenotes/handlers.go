package releasenotes

import (
	"net/http"
	"strconv"

	"web2term/backend/internal/noteplatform"
	"web2term/backend/internal/store"
)

// All public endpoints take the same query parameter, including the two POSTs.
func platformFilter(w http.ResponseWriter, r *http.Request, admin bool) (string, bool) {
	values, present := r.URL.Query()["platform"]
	if !present {
		if admin {
			return "", true
		}
		return noteplatform.Windows, true
	}
	if len(values) != 1 || !noteplatform.Valid(values[0]) || (!admin && values[0] == noteplatform.All) {
		message := "platform 必须是 windows 或 macos。"
		if admin {
			message = "platform 必须是 windows、macos 或 all。"
		}
		writeError(w, http.StatusBadRequest, "INVALID_PLATFORM", message)
		return "", false
	}
	return values[0], true
}

func (a *API) list(w http.ResponseWriter, r *http.Request) {
	machine, ok := machineID(w, r.URL.Query().Get("machineId"))
	if !ok {
		return
	}
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	platform, ok := platformFilter(w, r, false)
	if !ok {
		return
	}
	page, err := a.store.ListReleaseNotes(r.Context(), machine, platform, a.now().UnixMilli(), limit, offset)
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (a *API) detail(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	machine, ok := machineID(w, r.URL.Query().Get("machineId"))
	if !ok {
		return
	}
	platform, ok := platformFilter(w, r, false)
	if !ok {
		return
	}
	note, err := a.store.GetReleaseNote(r.Context(), id, machine, platform, a.now().UnixMilli())
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (a *API) markRead(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	var input struct {
		MachineID string `json:"machineId"`
	}
	if !decodeJSON(w, r, 1024, &input) {
		return
	}
	machine, ok := machineID(w, input.MachineID)
	if !ok {
		return
	}
	platform, ok := platformFilter(w, r, false)
	if !ok {
		return
	}
	readAt, err := a.store.MarkReleaseNoteRead(r.Context(), id, machine, platform, a.now().UnixMilli())
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "machineId": machine, "isRead": true, "readAt": readAt})
}

func (a *API) markAllRead(w http.ResponseWriter, r *http.Request) {
	var input struct {
		MachineID string `json:"machineId"`
	}
	if !decodeJSON(w, r, 1024, &input) {
		return
	}
	machine, ok := machineID(w, input.MachineID)
	if !ok {
		return
	}
	now := a.now().UnixMilli()
	platform, ok := platformFilter(w, r, false)
	if !ok {
		return
	}
	marked, err := a.store.MarkAllReleaseNotesRead(r.Context(), machine, platform, now)
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"machineId": machine, "markedCount": marked, "readAt": now})
}

func (a *API) adminList(w http.ResponseWriter, r *http.Request) {
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	var status *int
	if value := r.URL.Query().Get("status"); value != "" {
		parsed, err := strconv.Atoi(value)
		if err != nil || parsed < store.Draft || parsed > store.Offline {
			writeError(w, http.StatusBadRequest, "INVALID_STATUS", "status 必须是 0（草稿）、1（已发布）或 2（已下线）。")
			return
		}
		status = &parsed
	}
	platform, ok := platformFilter(w, r, true)
	if !ok {
		return
	}
	page, err := a.store.ListAdminReleaseNotesFiltered(r.Context(), status, platform, limit, offset)
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (a *API) adminDetail(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	note, err := a.store.GetAdminReleaseNote(r.Context(), id)
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (a *API) adminCreate(w http.ResponseWriter, r *http.Request) {
	var input store.NoteInput
	if !decodeJSON(w, r, 8*1024*1024, &input) {
		return
	}
	note, err := a.store.CreateReleaseNote(r.Context(), input, a.now().UnixMilli())
	if err != nil {
		a.failure(w, r, err)
		return
	}
	w.Header().Set("Location", "/api/v1/admin/release-notes/"+strconv.FormatInt(note.ID, 10))
	writeJSON(w, http.StatusCreated, note)
}

func (a *API) adminUpdate(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	var input store.NoteInput
	if !decodeJSON(w, r, 8*1024*1024, &input) {
		return
	}
	note, err := a.store.UpdateReleaseNote(r.Context(), id, input, a.now().UnixMilli())
	if err != nil {
		a.failure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (a *API) adminDelete(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteReleaseNote(r.Context(), id); err != nil {
		a.failure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
