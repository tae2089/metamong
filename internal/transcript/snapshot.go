package transcript

import (
	"errors"
	"io"
	"os"
)

// Snapshot decodes complete records in the final 2 MiB of an open transcript.
// It leaves out Claude's AI title.
func Snapshot(file *os.File) ([]Message, error) {
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("transcript is not a regular file")
	}
	const limit = 2 << 20
	size := min(info.Size(), limit)
	offset := info.Size() - size
	data := make([]byte, size)
	n, err := file.ReadAt(data, offset)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	r := reader{skipping: offset != 0}
	var c collector
	r.feed(data[:n], &c)
	msgs, _ := SplitTitle(c.msgs)
	return msgs, nil
}
