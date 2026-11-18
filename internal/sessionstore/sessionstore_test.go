package sessionstore_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/sessionstore"
	"github.com/doodlincorp/metamong/internal/surface"
)

const (
	idA = "0123456789abcdef0123456789abcdef"
	idB = "fedcba9876543210fedcba9876543210"
)

func open(t *testing.T) (*sessionstore.Dir, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sessions")
	d, err := sessionstore.Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	return d, path
}

func record(id string, created time.Time) sessionstore.Record {
	return sessionstore.Record{
		SessionID:  id,
		Title:      "hello",
		Created:    created,
		Transcript: "/tmp/x.jsonl",
		Surfaces: []surface.Surface{
			{ID: "chart", Kind: surface.KindVegaLite, Payload: json.RawMessage(`{"mark":"bar"}`), Revision: 3},
		},
	}
}

func TestOpen_CreatesPrivateDirectory(t *testing.T) {
	_, path := open(t)

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("Stat() error = %v", err)
	}
	if got := info.Mode().Perm(); got != 0o700 {
		t.Fatalf("mode = %o, want 700", got)
	}
}

func TestOpen_RejectsUnsafeDirectory(t *testing.T) {
	root := t.TempDir()
	open := filepath.Join(root, "open")
	if err := os.Mkdir(open, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(open, 0o777); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(t.TempDir(), link); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	for name, path := range map[string]string{"group writable": open, "symlink": link, "file": file} {
		t.Run(name, func(t *testing.T) {
			if _, err := sessionstore.Open(path); !errors.Is(err, sessionstore.ErrUnsafe) {
				t.Fatalf("Open() error = %v, want ErrUnsafe", err)
			}
		})
	}
}

func TestSaveLoad_RoundTripsInCreationOrder(t *testing.T) {
	d, _ := open(t)
	now := time.Date(2026, 11, 19, 10, 0, 0, 0, time.UTC)
	later, earlier := record(idA, now.Add(time.Minute)), record(idB, now)

	for _, r := range []sessionstore.Record{later, earlier} {
		if err := d.Save(r); err != nil {
			t.Fatalf("Save() error = %v", err)
		}
	}
	got, err := d.Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}

	if len(got) != 2 || got[0].SessionID != idB || got[1].SessionID != idA {
		t.Fatalf("Load() = %+v, want %s then %s", got, idB, idA)
	}
	r := got[1]
	if r.Title != "hello" || !r.Created.Equal(later.Created) || r.Transcript != later.Transcript {
		t.Fatalf("Load()[1] = %+v, want %+v", r, later)
	}
	if len(r.Surfaces) != 1 || r.Surfaces[0].Revision != 3 || string(r.Surfaces[0].Payload) != `{"mark":"bar"}` {
		t.Fatalf("Load()[1].Surfaces = %+v", r.Surfaces)
	}
}

func TestSave_WritesPrivateFileAndReplacesOldOne(t *testing.T) {
	d, path := open(t)
	r := record(idA, time.Now())
	if err := d.Save(r); err != nil {
		t.Fatal(err)
	}
	r.Title = "renamed"
	if err := d.Save(r); err != nil {
		t.Fatal(err)
	}

	entries, err := os.ReadDir(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("directory has %d entries, want 1", len(entries))
	}
	info, err := entries[0].Info()
	if err != nil {
		t.Fatal(err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("file mode = %o, want 600", got)
	}
	got, err := d.Load()
	if err != nil || len(got) != 1 || got[0].Title != "renamed" {
		t.Fatalf("Load() = %+v, %v; want one record titled renamed", got, err)
	}
}

func TestSave_RejectsBadSessionID(t *testing.T) {
	d, path := open(t)

	for _, id := range []string{"", "../escape", "ABCDEF0123456789ABCDEF0123456789", "abc"} {
		if err := d.Save(record(id, time.Now())); !errors.Is(err, sessionstore.ErrInvalidRecord) {
			t.Fatalf("Save(%q) error = %v, want ErrInvalidRecord", id, err)
		}
	}
	entries, _ := os.ReadDir(path)
	if len(entries) != 0 {
		t.Fatalf("directory has %d entries, want 0", len(entries))
	}
}

func TestDelete_RemovesRecordAndIgnoresMissing(t *testing.T) {
	d, _ := open(t)
	if err := d.Save(record(idA, time.Now())); err != nil {
		t.Fatal(err)
	}

	if err := d.Delete(idA); err != nil {
		t.Fatalf("Delete() error = %v", err)
	}
	if err := d.Delete(idA); err != nil {
		t.Fatalf("Delete() of a missing record error = %v, want nil", err)
	}
	got, err := d.Load()
	if err != nil || len(got) != 0 {
		t.Fatalf("Load() = %+v, %v; want none", got, err)
	}
}

func TestLoad_SkipsUnreadableFilesAndReportsThem(t *testing.T) {
	d, path := open(t)
	if err := d.Save(record(idA, time.Now())); err != nil {
		t.Fatal(err)
	}
	mismatch, err := json.Marshal(record(idA, time.Now()))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{
		idB + ".json":           []byte("{not json"),
		"1" + idA[1:] + ".json": mismatch,
		"notes.txt":             []byte("ignored"),
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(path, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	got, err := d.Load()

	if !errors.Is(err, sessionstore.ErrInvalidRecord) {
		t.Fatalf("Load() error = %v, want ErrInvalidRecord", err)
	}
	if len(got) != 1 || got[0].SessionID != idA {
		t.Fatalf("Load() = %+v, want only %s", got, idA)
	}
	if _, err := os.Stat(filepath.Join(path, idB+".json")); err != nil {
		t.Fatalf("Load() removed the unreadable file: %v", err)
	}
}
