// Package transcript follows a Claude Code transcript file and turns its
// lines into chat messages (spec §4.6).
package transcript

import (
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/fsnotify/fsnotify"
)

// PollInterval is how often a file is checked for new lines (spec §4.6).
const PollInterval = 250 * time.Millisecond

const (
	tailWindow = 2 << 20 // bytes read when a file is first opened
	maxLine    = 1 << 20 // longer lines are skipped
	readChunk  = 64 << 10
)

var errNotRegular = errors.New("not a regular file")

// Batch is one update of the conversation view. When Replace is true,
// Messages replace the whole view; otherwise a message whose ID was already
// sent replaces that message and the others are appended (spec §4.6).
type Batch struct {
	Replace  bool
	Messages []Message
}

// Follower follows one transcript file at a time. SetPath may be called
// from any goroutine; emit is called only from Run's goroutine.
type Follower struct {
	interval time.Duration
	emit     func(Batch)
	changed  chan struct{} // capacity 1: wakes Run after SetPath

	mu   sync.Mutex // guards path
	path string
}

// NewFollower returns a Follower that checks the file every interval and
// passes each update to emit. emit must not call back into the Follower.
func NewFollower(interval time.Duration, emit func(Batch)) *Follower {
	return &Follower{interval: interval, emit: emit, changed: make(chan struct{}, 1)}
}

// SetPath makes Run follow path from now on. It does not block. path must
// already be admitted (spec §4.6); Run still refuses symbolic links and
// files that are not regular.
func (f *Follower) SetPath(path string) {
	f.mu.Lock()
	f.path = path
	f.mu.Unlock()
	select {
	case f.changed <- struct{}{}:
	default: // Run is already woken; it reads the latest path.
	}
}

func (f *Follower) currentPath() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.path
}

// Run follows the file set by SetPath until ctx is done. Read errors only
// clear the view and are retried; they never stop Run (spec §4.6).
func (f *Follower) Run(ctx context.Context) {
	ticker := time.NewTicker(f.interval)
	defer ticker.Stop()
	r := &reader{}
	defer func() { r.close() }()
	watcher, _ := fsnotify.NewWatcher()
	var events <-chan fsnotify.Event
	var watchErrors <-chan error
	if watcher != nil {
		defer watcher.Close()
		events, watchErrors = watcher.Events, watcher.Errors
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-f.changed:
		case <-ticker.C:
		case event, ok := <-events:
			if !ok {
				events = nil
			}
			if event.Name != r.path {
				continue
			}
		case _, ok := <-watchErrors:
			if !ok {
				watchErrors = nil
			}
		}
		if p := f.currentPath(); p != r.path {
			switchWatch(watcher, r.path, p)
			r.close()
			r = &reader{path: p, replace: true}
		}
		if b, ok := r.poll(); ok {
			f.emit(b)
		}
	}
}

func switchWatch(watcher *fsnotify.Watcher, previous, next string) {
	if watcher == nil {
		return
	}
	if previous != "" {
		_ = watcher.Remove(filepath.Dir(previous))
	}
	if next != "" {
		_ = watcher.Add(filepath.Dir(next))
	}
}

// reader holds the read state of one path.
type reader struct {
	path    string
	file    *os.File
	off     int64  // next byte to read
	partial []byte // start of a line whose '\n' has not arrived
	// skipping drops bytes up to the next '\n': the line was cut by the
	// tail window or is longer than maxLine.
	skipping bool
	dec      decoder
	// replace makes the next batch replace the view.
	replace bool
}

// poll reads what is new and returns a batch when there is something to
// show.
func (r *reader) poll() (Batch, bool) {
	if r.path == "" {
		return r.unavailable(fs.ErrNotExist)
	}
	if r.file != nil {
		changed, err := r.changed()
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			logUnavailable("stat failed", err)
		}
		if err != nil || changed {
			r.restart()
		}
	}
	if r.file == nil {
		if err := r.open(); err != nil {
			return r.unavailable(err)
		}
	}
	c := collector{msgs: []Message{}}
	if err := r.read(&c); err != nil {
		logUnavailable("read failed", err)
		r.restart()
		return Batch{}, false
	}
	if r.replace {
		r.replace = false
		return Batch{Replace: true, Messages: c.msgs}, true
	}
	return Batch{Messages: c.msgs}, len(c.msgs) > 0
}

// unavailable clears the view once when the file cannot be opened.
func (r *reader) unavailable(err error) (Batch, bool) {
	if !r.replace {
		return Batch{}, false
	}
	if !errors.Is(err, fs.ErrNotExist) {
		logUnavailable("open failed", err)
	}
	r.replace = false
	return Batch{Replace: true, Messages: []Message{}}, true
}

// changed reports whether the file at path was replaced or shrank.
func (r *reader) changed() (bool, error) {
	open, err := r.file.Stat()
	if err != nil {
		return false, err
	}
	onDisk, err := os.Lstat(r.path)
	if err != nil {
		return false, err
	}
	return !os.SameFile(open, onDisk) || open.Size() < r.off, nil
}

// open opens path without following a symbolic link in its last element.
// O_NONBLOCK keeps a FIFO put there from blocking the open.
func (r *reader) open() error {
	f, err := os.OpenFile(r.path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return err
	}
	info, err := f.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = errNotRegular
	}
	if err != nil {
		_ = f.Close() // read-only; nothing to flush
		return err
	}
	r.file = f
	if start := info.Size() - tailWindow; start > 0 {
		// Start one byte early: if that byte is '\n', only it is dropped
		// and the first line in the window is kept whole.
		r.off = start - 1
		r.skipping = true
	}
	return nil
}

// read reads from off to the current end of the file.
func (r *reader) read(c *collector) error {
	info, err := r.file.Stat()
	if err != nil {
		return err
	}
	buf := make([]byte, readChunk)
	for r.off < info.Size() {
		n, err := r.file.ReadAt(buf[:min(int64(len(buf)), info.Size()-r.off)], r.off)
		r.off += int64(n)
		r.feed(buf[:n], c)
		if errors.Is(err, io.EOF) {
			return nil // shrank while reading; the next poll rereads
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// feed splits data into lines and decodes each complete one.
func (r *reader) feed(data []byte, c *collector) {
	for len(data) > 0 {
		i := bytes.IndexByte(data, '\n')
		if i < 0 {
			r.hold(data)
			return
		}
		seg := data[:i]
		data = data[i+1:]
		if r.skipping {
			r.skipping = false
			continue
		}
		line := seg
		if len(r.partial) > 0 {
			r.partial = append(r.partial, seg...)
			line = r.partial
		}
		if len(line) <= maxLine {
			c.add(r.dec.decode(line))
		}
		r.partial = r.partial[:0]
	}
}

// hold keeps the start of an unfinished line, or skips it once it is too
// long.
func (r *reader) hold(data []byte) {
	if r.skipping {
		return
	}
	r.partial = append(r.partial, data...)
	if len(r.partial) > maxLine {
		r.partial = r.partial[:0]
		r.skipping = true
	}
}

// restart drops the read state so the next poll rereads the file.
func (r *reader) restart() {
	r.close()
	*r = reader{path: r.path, replace: true}
}

func (r *reader) close() {
	if r.file != nil {
		_ = r.file.Close() // read-only; nothing to flush
		r.file = nil
	}
}

// logUnavailable logs why the transcript cannot be read. The path is left
// out (spec §4.6), so only the underlying error of a *fs.PathError is kept.
func logUnavailable(what string, err error) {
	if pe, ok := errors.AsType[*fs.PathError](err); ok {
		err = pe.Err
	}
	slog.Warn("transcript unavailable", "reason", what, "error", err.Error())
}
