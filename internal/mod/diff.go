package mod

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// DiffLine is one line in a code diff shown for human approval of a Custom Mod.
type DiffLine struct {
	Kind string `json:"kind"` // "ctx", "add", or "del"
	Text string `json:"text"`
}

// CodeHash returns the lowercase SHA-256 hex digest of a custom mod's source code.
func CodeHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

// BuildDiff computes a compact line-by-line diff between oldCode and newCode
// using LCS so users can review exact additions and deletions before approval.
func BuildDiff(oldCode, newCode string) []DiffLine {
	oldLines := splitLines(oldCode)
	newLines := splitLines(newCode)

	if len(oldLines) == 0 {
		out := make([]DiffLine, 0, len(newLines))
		for _, l := range newLines {
			out = append(out, DiffLine{Kind: "add", Text: l})
		}
		return out
	}

	m, n := len(oldLines), len(newLines)
	// Bound LCS table memory for very large custom mods by falling back to
	// a simple delete-old / add-new diff when line count product is huge.
	if m*n > 250_000 {
		out := make([]DiffLine, 0, m+n)
		for _, l := range oldLines {
			out = append(out, DiffLine{Kind: "del", Text: l})
		}
		for _, l := range newLines {
			out = append(out, DiffLine{Kind: "add", Text: l})
		}
		return out
	}

	dp := lcsTable(oldLines, newLines)

	var out []DiffLine
	i, j := 0, 0
	for i < m && j < n {
		switch {
		case oldLines[i] == newLines[j]:
			out = append(out, DiffLine{Kind: "ctx", Text: oldLines[i]})
			i++
			j++
		case dp[i+1][j] >= dp[i][j+1]:
			out = append(out, DiffLine{Kind: "del", Text: oldLines[i]})
			i++
		default:
			out = append(out, DiffLine{Kind: "add", Text: newLines[j]})
			j++
		}
	}
	for ; i < m; i++ {
		out = append(out, DiffLine{Kind: "del", Text: oldLines[i]})
	}
	for ; j < n; j++ {
		out = append(out, DiffLine{Kind: "add", Text: newLines[j]})
	}
	return out
}

func lcsTable(oldLines, newLines []string) [][]int {
	m, n := len(oldLines), len(newLines)
	dp := make([][]int, m+1)
	for i := range dp {
		dp[i] = make([]int, n+1)
	}
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			switch {
			case oldLines[i] == newLines[j]:
				dp[i][j] = dp[i+1][j+1] + 1
			case dp[i+1][j] >= dp[i][j+1]:
				dp[i][j] = dp[i+1][j]
			default:
				dp[i][j] = dp[i][j+1]
			}
		}
	}
	return dp
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
}
