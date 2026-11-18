package session

import "time"

// OutputInterval is how often collected PTY output goes to the frontend.
const OutputInterval = 16 * time.Millisecond

// MaxOutputBatch is the batch size that is sent at once without waiting for
// the next tick.
const MaxOutputBatch = 256 << 10

// BatchOutput collects chunks from in and calls emit with the collected bytes
// on each tick, or at once when they exceed maxBytes. It never emits an
// empty batch. When in is closed it emits the rest and returns. emit owns the
// slice it receives.
func BatchOutput(in <-chan []byte, tick <-chan time.Time, maxBytes int, emit func([]byte)) {
	var buf []byte
	flush := func() {
		if len(buf) > 0 {
			emit(buf)
			buf = nil
		}
	}
	for {
		select {
		case chunk, ok := <-in:
			if !ok {
				flush()
				return
			}
			buf = append(buf, chunk...)
			if len(buf) > maxBytes {
				flush()
			}
		case <-tick:
			flush()
		}
	}
}
