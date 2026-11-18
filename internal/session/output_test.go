package session_test

import (
	"bytes"
	"testing"
	"time"

	"github.com/doodlincorp/metamong/internal/session"
)

type batchRun struct {
	in      chan []byte
	tick    chan time.Time
	batches chan []byte
	done    chan struct{}
}

func startBatch(t *testing.T, maxBytes int) *batchRun {
	t.Helper()
	r := &batchRun{
		in:      make(chan []byte),
		tick:    make(chan time.Time),
		batches: make(chan []byte, 16),
		done:    make(chan struct{}),
	}
	go func() {
		defer close(r.done)
		session.BatchOutput(r.in, r.tick, maxBytes, func(b []byte) { r.batches <- b })
	}()
	t.Cleanup(func() {
		select {
		case <-r.done:
		default:
			close(r.in)
			<-r.done
		}
	})
	return r
}

func (r *batchRun) next(t *testing.T) []byte {
	t.Helper()
	select {
	case b := <-r.batches:
		return b
	case <-time.After(5 * time.Second):
		t.Fatal("BatchOutput() emitted nothing")
		return nil
	}
}

func (r *batchRun) none(t *testing.T) {
	t.Helper()
	select {
	case b := <-r.batches:
		t.Fatalf("BatchOutput() emitted %q, want nothing", b)
	default:
	}
}

func TestBatchOutput_EmitsCollectedOutputOnTick(t *testing.T) {
	r := startBatch(t, 1024)
	r.in <- []byte("ab")
	r.in <- []byte("cd")
	r.none(t)

	r.tick <- time.Time{}
	if got := r.next(t); string(got) != "abcd" {
		t.Errorf("batch = %q, want %q", got, "abcd")
	}
}

func TestBatchOutput_SkipsEmptyTick(t *testing.T) {
	r := startBatch(t, 1024)
	r.tick <- time.Time{}
	r.tick <- time.Time{}
	r.in <- []byte("x")
	r.tick <- time.Time{}
	// An empty batch from the first two ticks would arrive before "x".
	if got := r.next(t); string(got) != "x" {
		t.Errorf("first batch = %q, want %q", got, "x")
	}
}

func TestBatchOutput_EmitsAtOnceWhenOverLimit(t *testing.T) {
	r := startBatch(t, 4)
	r.in <- []byte("abc")
	r.none(t)
	r.in <- []byte("defgh")
	if got := r.next(t); string(got) != "abcdefgh" {
		t.Errorf("batch = %q, want %q", got, "abcdefgh")
	}
}

func TestBatchOutput_FlushesRestWhenInputEnds(t *testing.T) {
	r := startBatch(t, 1024)
	r.in <- []byte("tail")
	close(r.in)
	<-r.done
	if got := r.next(t); string(got) != "tail" {
		t.Errorf("final batch = %q, want %q", got, "tail")
	}
	r.none(t)
}

func TestBatchOutput_EmittedBatchIsNotReused(t *testing.T) {
	r := startBatch(t, 1024)
	r.in <- []byte("first")
	r.tick <- time.Time{}
	first := r.next(t)
	r.in <- []byte("XXXXX")
	r.tick <- time.Time{}
	_ = r.next(t)
	if !bytes.Equal(first, []byte("first")) {
		t.Errorf("first batch changed to %q after the next batch", first)
	}
}
