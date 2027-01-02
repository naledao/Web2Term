package store

import (
	"errors"
	"path/filepath"
	"testing"
)

func feedbackUser(t *testing.T, s *Store, email string, now int64) User {
	t.Helper()
	if err := s.ReserveCode(t.Context(), email, []byte("hash-"+email), now); err != nil {
		t.Fatal(err)
	}
	user, err := s.LoginWithCode(t.Context(), email, []byte("hash-"+email), now+1, "usr_"+email)
	if err != nil {
		t.Fatal(err)
	}
	return user
}

func TestFeedbackIsScopedToUserAndFallsBackToLoginEmail(t *testing.T) {
	s := openTestStore(t)
	ctx := t.Context()
	owner := feedbackUser(t, s, "owner@example.invalid", 1000)
	other := feedbackUser(t, s, "other@example.invalid", 1000)

	first, err := s.CreateFeedback(ctx, owner.ID, FeedbackInput{MachineID: machineA, Category: "bug", Content: "崩溃了", AppVersion: "0.1.242", Platform: "win32-x64"}, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if first.Email != owner.Email || first.Status != FeedbackPending || first.CreatedAt != 2000 || first.UpdatedAt != 2000 {
		t.Fatalf("unexpected first feedback: %+v", first)
	}
	second, err := s.CreateFeedback(ctx, owner.ID, FeedbackInput{Category: "feature", Content: "想要导出", Email: "contact@example.invalid"}, 3000)
	if err != nil || second.Email != "contact@example.invalid" {
		t.Fatalf("explicit contact email: %+v %v", second, err)
	}
	if _, err := s.CreateFeedback(ctx, other.ID, FeedbackInput{Category: "other", Content: "别人的"}, 2500); err != nil {
		t.Fatal(err)
	}

	items, total, err := s.ListFeedback(ctx, owner.ID, 20, 0)
	if err != nil || total != 2 || len(items) != 2 || items[0].ID != second.ID || items[1].ID != first.ID {
		t.Fatalf("owner list: %+v total=%d %v", items, total, err)
	}
	page, total, err := s.ListFeedback(ctx, owner.ID, 1, 1)
	if err != nil || total != 2 || len(page) != 1 || page[0].ID != first.ID {
		t.Fatalf("owner second page: %+v total=%d %v", page, total, err)
	}
	var machine *string
	if err := s.db.QueryRow("SELECT machine_id FROM app_feedback WHERE id = ?", second.ID).Scan(&machine); err != nil || machine != nil {
		t.Fatalf("empty machine id should be NULL: %v %v", machine, err)
	}
}

func TestFeedbackDailyQuotaAndDisabledUser(t *testing.T) {
	s := openTestStore(t)
	ctx := t.Context()
	user := feedbackUser(t, s, "quota@example.invalid", 1000)
	const day = 24 * 60 * 60 * 1000
	start := int64(10 * day)
	for i := 0; i < FeedbackDailyLimit; i++ {
		if _, err := s.CreateFeedback(ctx, user.ID, FeedbackInput{Category: "bug", Content: "x"}, start+int64(i)); err != nil {
			t.Fatalf("feedback %d: %v", i, err)
		}
	}
	if _, err := s.CreateFeedback(ctx, user.ID, FeedbackInput{Category: "bug", Content: "x"}, start+100); !errors.Is(err, ErrFeedbackQuota) {
		t.Fatalf("quota not enforced: %v", err)
	}
	if _, err := s.CreateFeedback(ctx, user.ID, FeedbackInput{Category: "bug", Content: "x"}, start+day); err != nil {
		t.Fatalf("quota should roll after 24 hours: %v", err)
	}
	if _, err := s.db.Exec("UPDATE user_account SET enabled = 0 WHERE id = ?", user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateFeedback(ctx, user.ID, FeedbackInput{Category: "bug", Content: "x"}, start+2*day); !errors.Is(err, ErrUserDisabled) {
		t.Fatalf("disabled user accepted: %v", err)
	}
}

func TestFeedbackSchemaRejectsInvalidRows(t *testing.T) {
	s := openTestStore(t)
	user := feedbackUser(t, s, "schema@example.invalid", 1000)
	for _, input := range []FeedbackInput{
		{Category: "praise", Content: "x"},
		{Category: "bug", Content: "   "},
		{Category: "bug", Content: "x", Email: "no-at-sign"},
		{Category: "bug", Content: "x", MachineID: "short"},
	} {
		if _, err := s.CreateFeedback(t.Context(), user.ID, input, 2000); err == nil {
			t.Fatalf("schema accepted %+v", input)
		}
	}
}

func TestAdminEmailsListsOnlyEnabledAdministrators(t *testing.T) {
	s := openTestStore(t)
	ctx := t.Context()
	first := feedbackUser(t, s, "first-admin@example.invalid", 1000)
	feedbackUser(t, s, "user@example.invalid", 1000)
	disabled := feedbackUser(t, s, "disabled-admin@example.invalid", 1000)
	second := feedbackUser(t, s, "second-admin@example.invalid", 1000)
	for _, user := range []User{first, disabled, second} {
		if err := s.SetUserRole(ctx, user.ID, "ADMIN"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.Exec("UPDATE user_account SET enabled = 0 WHERE id = ?", disabled.ID); err != nil {
		t.Fatal(err)
	}
	emails, err := s.AdminEmails(ctx)
	if err != nil || len(emails) != 2 || emails[0] != first.Email || emails[1] != second.Email {
		t.Fatalf("admin emails: %v %v", emails, err)
	}
}

func TestFeedbackUploadsExpireAndRollback(t *testing.T) {
	s := openTestStore(t)
	ctx := t.Context()
	user := feedbackUser(t, s, "files@example.invalid", 1000)
	stage := func(name string) string {
		id, err := s.StageFeedbackUpload(ctx, user.ID, Attachment{Name: name, Size: 1}, 2000)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	create := func(now int64, ids ...string) (Feedback, error) {
		return s.CreateFeedback(ctx, user.ID, FeedbackInput{Category: "bug", Content: "details", AttachmentIDs: ids}, now)
	}
	a, b, c := stage("a"), stage("b"), stage("c")
	for _, ids := range [][]string{{a, a}, {a, "invalid"}, {a, b, c, a, b, c, a}} {
		if _, err := create(3000, ids...); !errors.Is(err, ErrFeedbackAttachment) {
			t.Fatalf("accepted invalid IDs: %v", err)
		}
	}
	item, err := create(3001, b, a)
	if err != nil || len(item.Attachments) != 2 || item.Attachments[0].Name != "b" || item.Attachments[1].Name != "a" {
		t.Fatalf("retry order: %+v %v", item, err)
	}
	if _, err := create(2000+feedbackDayMillis, c); !errors.Is(err, ErrFeedbackAttachment) {
		t.Fatalf("expired: %v", err)
	}
}

func TestFeedbackAttachmentMigrationPreservesTextOnlyRows(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "feedback.db")
	old := legacyV2(t, path)
	t.Cleanup(func() { old.Close() })
	if _, err := old.db.ExecContext(ctx, releaseNotesSchema+feedbackSchema+`PRAGMA user_version = 4;
		INSERT INTO user_account (public_id, email, nickname) VALUES ('usr_legacy', 'legacy@example.invalid', 'Legacy');
		INSERT INTO app_feedback (user_id, category, content, email, created_at, updated_at)
			SELECT id, 'bug', 'old feedback', email, 1000, 1000 FROM user_account;`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	items, total, _, err := db.ListAdminFeedback(ctx, AdminFeedbackFilter{}, 20, 0)
	if err != nil || total != 1 || len(items) != 1 || items[0].Content != "old feedback" || len(items[0].Attachments) != 0 {
		t.Fatalf("migrated feedback: %+v %v", items, err)
	}
}
