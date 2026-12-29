package match

import (
	"math"
	"regexp"
	"strings"
	"unicode"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
)

var genericName = regexp.MustCompile(`^(part|assembly|asm|body|solid|component|comp|link|product|shape|unnamed|nauo|copy of .*)?[\s_\-.]*\d*$`)

// IsGeneric reports names an exporter generates (Part001, Link0012, "") that carry
// no identity across revisions.
func IsGeneric(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return n == "" || genericName.MatchString(n)
}

func normalizeName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	space := false
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			space = false
		} else if !space {
			b.WriteByte(' ')
			space = true
		}
	}
	return strings.TrimSpace(b.String())
}

func tokens(s string) map[string]bool {
	out := map[string]bool{}
	for _, t := range strings.Fields(s) {
		out[t] = true
	}
	return out
}

func levenshtein(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			c := 1
			if ra[i-1] == rb[j-1] {
				c = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+c)
		}
		prev, cur = cur, prev
	}
	return prev[len(rb)]
}

// NameSimilarity is 1 for equal normalised names, else a mix of token overlap and
// edit distance. Generic names score 0 against everything.
func NameSimilarity(a, b string) float64 {
	if IsGeneric(a) || IsGeneric(b) {
		return 0
	}
	na, nb := normalizeName(a), normalizeName(b)
	if na == nb {
		return 1
	}
	ta, tb := tokens(na), tokens(nb)
	inter := 0
	for t := range ta {
		if tb[t] {
			inter++
		}
	}
	union := len(ta) + len(tb) - inter
	jac := 0.0
	if union > 0 {
		jac = float64(inter) / float64(union)
	}
	l := max(len([]rune(na)), len([]rune(nb)))
	ed := 1 - float64(levenshtein(na, nb))/float64(max(l, 1))
	return 0.5*jac + 0.5*ed
}

func rel(a, b float64) float64 {
	m := math.Max(math.Abs(a), math.Abs(b))
	if m < 1e-12 {
		return 0
	}
	return math.Abs(a-b) / m
}

// GeometrySimilarity compares two parts' descriptors. It is a ranking signal for
// candidate scoring only, never proof that two shapes are the same.
func GeometrySimilarity(a, b *extraction.Definition) float64 {
	if a.Geometry != "" && a.Geometry == b.Geometry {
		return 1
	}
	pa, pb := a.Props, b.Props
	if pa == nil || pb == nil {
		return 0
	}
	terms := []struct{ d, w float64 }{
		{rel(pa.Volume, pb.Volume), 2},
		{rel(pa.Area, pb.Area), 2},
		{rel(pa.Dims[0], pb.Dims[0]), 1},
		{rel(pa.Dims[1], pb.Dims[1]), 1},
		{rel(pa.Dims[2], pb.Dims[2]), 1},
		{rel(pa.PrincipalMoments[0], pb.PrincipalMoments[0]), 0.5},
		{rel(pa.PrincipalMoments[1], pb.PrincipalMoments[1]), 0.5},
		{rel(pa.PrincipalMoments[2], pb.PrincipalMoments[2]), 0.5},
		{rel(float64(pa.Faces), float64(pb.Faces)), 0.5},
		{rel(float64(pa.Edges), float64(pb.Edges)), 0.5},
		{d2Distance(pa.D2, pb.D2), 2},
	}
	var s, w float64
	for _, t := range terms {
		s += t.d * t.w
		w += t.w
	}
	return math.Exp(-(s / w) / 0.25)
}

func d2Distance(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0.5
	}
	var num, den float64
	for i := range a {
		num += math.Abs(a[i] - b[i])
		den += math.Max(math.Abs(a[i]), math.Abs(b[i]))
	}
	if den == 0 {
		return 0
	}
	return num / den
}
