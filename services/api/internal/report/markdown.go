// Package report renders a revision comparison for people (Markdown) and tools (CSV).
package report

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
)

var order = []string{diff.Added, diff.Removed, diff.GeometryModified, diff.GeometryUnknown, diff.PositionModified,
	diff.QuantityChanged, diff.HierarchyChanged, diff.MetadataChanged, diff.UnresolvedIdentity}

// Display labels match the browser list. Machine-readable categories stay unchanged.
func label(category string) string {
	switch category {
	case diff.GeometryModified:
		return "reshaped"
	case diff.GeometryUnknown:
		return "shape inconclusive"
	case diff.PositionModified:
		return "moved"
	case diff.HierarchyChanged:
		return "in another assembly"
	case diff.MetadataChanged:
		return "renamed, renumbered or recolored"
	case diff.UnresolvedIdentity:
		return "match inconclusive"
	}
	return strings.ReplaceAll(category, "_", " ")
}

func Markdown(w io.Writer, title string, r *diff.Report) {
	fmt.Fprintf(w, "## %s\n\n", title) // the caller escapes the file names in it
	changes(w, r)
	for _, remark := range r.Remarks {
		fmt.Fprintf(w, "\n%s\n\n", remark.Text)
	}
	for i, u := range r.Undrawn {
		if i == 10 {
			fmt.Fprintf(w, "- and %d more\n", len(r.Undrawn)-i)
			break
		}
		fmt.Fprintf(w, "- %s: %d\n", Code(u.Name), max(u.Base, u.Head))
	}
}

func changes(w io.Writer, r *diff.Report) {
	shift := ""
	if g := r.Registration; g != nil {
		at := g.TranslationMM
		for i := range at {
			at[i] = math.Round(at[i]*1000)/1000 + 0 // adding zero turns -0 into 0
		}
		shift = fmt.Sprintf("The whole model sits elsewhere in this export: %d of %d matched parts with unchanged geometry moved by the same transform (%.3f, %.3f, %.3f) mm, %.3f°. That is a coordinate change, not a design change",
			g.Agreeing, g.Of, at[0], at[1], at[2], g.RotationDeg)
	}
	spins := ""
	if n := r.SymmetricSpins; n > 0 {
		who := "1 part occurrence only turned about its own axis of mass symmetry with the centre fixed. It is not listed as a move"
		if n > 1 {
			who = fmt.Sprintf("%d part occurrences only turned about their own axis of mass symmetry with the centre fixed. They are not listed as moves", n)
		}
		spins = who + "; whether the shape itself is symmetric about that axis was not checked.\n\n"
	}
	differing := false
	for _, remark := range r.Remarks {
		differing = differing || remark.Differs
	}
	if len(r.Changes) == 0 {
		if shift == "" && spins == "" {
			if differing {
				fmt.Fprintln(w, "No listed changes; see the differences below.")
			} else if len(r.Remarks) > 0 { // a remark can name input that was not compared
				fmt.Fprintln(w, "No listed changes; see the notes below.")
			} else {
				fmt.Fprintln(w, "No changes detected within supported checks.")
			}
		} else if shift == "" {
			fmt.Fprint(w, spins)
		} else if spins != "" || len(r.Remarks) > 0 || r.Registration.Agreeing < r.Registration.Of { // the rest may have moved too, or only turned
			fmt.Fprintf(w, "%s.\n\n%s", shift, spins)
		} else {
			fmt.Fprintf(w, "%s. No other changes detected within supported checks.\n", shift)
		}
		return
	}
	var parts []string
	for _, c := range order {
		if n := r.Counts[c]; n > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", n, label(c)))
		}
	}
	fmt.Fprintf(w, "%s.\n\n", strings.Join(parts, ", "))
	if shift != "" {
		fmt.Fprintf(w, "%s; moves below are relative to it.\n\n", shift)
	}
	fmt.Fprint(w, spins)
	if r.Reframed > 0 {
		where := "in world space"
		if r.Registration != nil {
			where = "relative to the rest of the model"
		}
		fmt.Fprintf(w, "%d placements changed only because the exporter moved a part or sub-assembly frame; nothing moved %s, so they are not listed.\n\n", r.Reframed, where)
	}
	fmt.Fprintln(w, "| Change | Component | Detail |")
	fmt.Fprintln(w, "|---|---|---|")
	frame := " (in world space)"
	if r.Registration != nil {
		frame = " (relative to the rest of the model)"
	}
	colours := 0
	for _, cat := range order {
		for _, c := range r.Changes {
			if c.Category != cat || c.Category == diff.QuantityChanged {
				continue
			}
			// Exporters reassign colours freely; one line says how many, the JSON has each.
			if c.Category == diff.MetadataChanged && c.Field == "color" {
				colours++
				continue
			}
			text := detail(c)
			if c.Category == diff.PositionModified {
				text += frame
				if m, ok := c.Evidence.(map[string]any); ok {
					if m["same_shape_after_turn"] == true {
						text += ". The shape is the same after this turn. It can also mean that a hole or other feature moved, for example to the mirrored place"
					}
					if m["shape_compared"] == false {
						text += ". Its shape was not compared with the old one"
					}
				}
			}
			word := label(c.Category)
			if c.Category == diff.MetadataChanged && c.Field == "name" {
				word = "renamed"
			}
			fmt.Fprintf(w, "| %s | %s | %s |\n", word, Code(c.Name), text)
		}
	}
	if colours > 0 {
		fmt.Fprintf(w, "| recolored | %d parts | colour only (listed in the JSON report) |\n", colours)
	}
	var bom []diff.BOMLine
	for _, l := range r.BOM {
		if l.Delta != 0 {
			bom = append(bom, l)
		}
	}
	if len(bom) > 0 {
		fmt.Fprint(w, "\n**Bill of materials**\n\n")
		fmt.Fprintln(w, "| Part | Before | After | Change |")
		fmt.Fprintln(w, "|---|---:|---:|---:|")
		for _, l := range bom {
			fmt.Fprintf(w, "| %s | %d | %d | %+d |\n", Code(l.Name), l.BaseQty, l.HeadQty, l.Delta)
		}
	}
	if len(r.GeometryBOM) > 0 && !sameBOM(bom, r.GeometryBOM) {
		fmt.Fprint(w, "\n**Parts by geometry** (identical shapes counted together, whatever the exporter called them)\n\n")
		fmt.Fprintln(w, "| Part | Before | After | Change |")
		fmt.Fprintln(w, "|---|---:|---:|---:|")
		for _, l := range r.GeometryBOM {
			fmt.Fprintf(w, "| %s | %d | %d | %+d |\n", Code(l.Name), l.BaseQty, l.HeadQty, l.Delta)
		}
	}
	if len(r.Impacted) > 0 {
		fmt.Fprint(w, "\n**Assemblies containing a change** (structural dependency, not a verdict)\n\n")
		seen := map[string]bool{}
		shown, more := 0, 0
		for _, im := range r.Impacted {
			because := make([]string, len(im.Because))
			for i, b := range im.Because {
				// The suffix is a known category or an instance reason. Names stay escaped.
				if split := strings.LastIndex(b, ": "); split >= 0 {
					name, reason := b[:split], b[split+2:]
					if slices.Contains(order, reason) {
						word := label(reason)
						b = name + ": " + word
					}
				}
				because[i] = Code(b)
			}
			line := fmt.Sprintf("- %s: %s\n", Code(im.Name), strings.Join(because, "; "))
			if seen[line] {
				continue
			}
			seen[line] = true
			if shown == 15 {
				more++
				continue
			}
			fmt.Fprint(w, line)
			shown++
		}
		if more > 0 {
			fmt.Fprintf(w, "- and %d more\n", more)
		}
	}
}

// The geometry table is redundant only if every displayed name and quantity agrees.
func sameBOM(a, b []diff.BOMLine) bool {
	type key struct {
		name                 string
		before, after, delta int
	}
	counts := map[key]int{}
	if len(a) != len(b) {
		return false
	}
	for _, l := range a {
		counts[key{l.Name, l.BaseQty, l.HeadQty, l.Delta}]++
	}
	for _, l := range b {
		k := key{l.Name, l.BaseQty, l.HeadQty, l.Delta}
		if counts[k] == 0 {
			return false
		}
		counts[k]--
	}
	return true
}

func holeDetail(e map[string]any) string {
	holes, ok := e["holes"].([]any)
	if !ok {
		return ""
	}
	number := func(h map[string]any, key string) (float64, bool) {
		v, ok := h[key].(float64)
		return v, ok && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0
	}
	mm := func(v float64) string {
		if v != 0 && v < 0.0005 {
			return fmt.Sprintf("%.4g", v)
		}
		if v == 0 {
			return "0"
		}
		return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.3f", v), "0"), ".")
	}
	var lines []string
	for _, item := range holes {
		h, ok := item.(map[string]any)
		if !ok {
			return ""
		}
		diameter, ok := number(h, "diameter_mm")
		if !ok {
			return ""
		}
		size := mm(diameter)
		switch h["change"] {
		case "added":
			lines = append(lines, "new "+size+" mm hole")
		case "removed":
			lines = append(lines, "removed "+size+" mm hole")
		case "moved":
			distance, ok := number(h, "distance_mm")
			if !ok {
				return ""
			}
			lines = append(lines, size+" mm hole moved "+mm(distance)+" mm")
		case "resized":
			previous, ok := number(h, "before_mm")
			if !ok {
				return ""
			}
			before := mm(previous)
			if diameter != previous && size == before {
				// Keep enough of the reported values to distinguish the two diameters.
				size, before = strconv.FormatFloat(diameter, 'g', -1, 64), strconv.FormatFloat(previous, 'g', -1, 64)
			}
			lines = append(lines, "hole resized from "+before+" to "+size+" mm")
		default:
			return ""
		}
	}
	return strings.Join(lines, "; ")
}

func detail(c diff.Change) string {
	switch c.Category {
	case diff.PositionModified:
		if m, ok := c.Evidence.(map[string]any); ok {
			where := ""
			if m["same_shape_after_turn"] == true { // a hole that seems to have moved went much further
				where = " at its centre"
			}
			text := fmt.Sprintf("moved %.3f mm%s, turned %.3f°", m["world_translation_mm"], where, m["world_rotation_deg"])
			if text == "moved 0.000 mm, turned 0.000°" {
				return "moved less than 0.001 mm, turned less than 0.001°"
			}
			return text
		}
	case diff.GeometryModified:
		b, _ := c.Before.(map[string]any)
		a, _ := c.After.(map[string]any)
		if e, ok := c.Evidence.(map[string]any); ok && e["mirrored"] == true {
			return "replaced by its mirror image, or a feature moved to the mirrored place"
		}
		var changed []string
		if e, ok := c.Evidence.(map[string]any); ok {
			if text := holeDetail(e); text != "" {
				changed = append(changed, text)
			}
		}
		oldSize, oldOK := b["dims_mm"].([3]float64)
		newSize, newOK := a["dims_mm"].([3]float64)
		if oldOK && newOK && oldSize != newSize {
			changed = append(changed, fmt.Sprintf("size %g x %g x %g → %g x %g x %g mm",
				oldSize[0], oldSize[1], oldSize[2], newSize[0], newSize[1], newSize[2]))
		}
		// A computed volume differs in its last digits, so less than a thousandth is no change.
		for _, format := range []string{"%.1f", "%.3f"} {
			if before, after := fmt.Sprintf(format, b["volume_mm3"]), fmt.Sprintf(format, a["volume_mm3"]); before != after {
				changed = append(changed, "volume "+before+" → "+after+" mm³")
				break
			}
		}
		if b["faces"] != a["faces"] {
			changed = append(changed, fmt.Sprintf("faces %v → %v", b["faces"], a["faces"]))
		}
		if len(changed) == 0 {
			return "reshaped"
		}
		return strings.Join(changed, ", ")
	case diff.GeometryUnknown:
		if c.TimedOut() {
			return "the shape check ran out of time, so this part may or may not have changed"
		}
		if e, ok := c.Evidence.(map[string]any); ok && e[diff.Rounding] != nil {
			return fmt.Sprintf("same shape to within the rounding of the files (%.2g mm), so a smaller edit would not show", e[diff.Rounding])
		}
		return "geometry differs in the file but the exact check could not decide"
	case diff.MetadataChanged, diff.HierarchyChanged:
		return fmt.Sprintf("%s: %s → %s", orDefault(c.Field, "parent"), Code(fmtAny(c.Before)), Code(fmtAny(c.After)))
	case diff.UnresolvedIdentity:
		return "more than one plausible match; needs confirmation"
	}
	return ""
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

// Code shows a name from a CAD file or a repository as literal text on one line. Whoever writes the file
// chooses the name, so it must not become a link, an image, HTML or another table cell.
func Code(name string) string {
	clean := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '`' {
			return ' '
		}
		return r
	}, name))
	if r := []rune(clean); len(r) > 300 {
		clean = string(r[:299]) + "…"
	}
	if clean == "" {
		return "—"
	}
	// GitHub splits table cells at a pipe even inside code.
	return "`" + strings.ReplaceAll(clean, "|", "\\|") + "`"
}

func CSV(w io.Writer, r *diff.Report) error {
	cw := csv.NewWriter(w)
	cw.Write([]string{"category", "level", "component", "field", "before", "after"})
	cs := append([]diff.Change(nil), r.Changes...)
	sort.SliceStable(cs, func(i, j int) bool { return cs[i].Category < cs[j].Category })
	for _, c := range cs {
		after := fmtAny(c.After)
		if c.Category == diff.PositionModified && c.After == nil { // the only part of a file has no placement
			after = detail(c)
		}
		cw.Write([]string{c.Category, c.Level, c.Name, c.Field, fmtAny(c.Before), after})
	}
	cw.Flush()
	return cw.Error()
}

func fmtAny(v any) string {
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}

// Interference lists positive-volume overlaps and inconclusive checks. Contact is
// counted but not listed: touching faces are normal in an assembly.
func Interference(w io.Writer, a *graph.Assembly, out *analysis.Output) {
	st := out.Stats
	counts := map[string]int{}
	for _, p := range out.Pairs {
		counts[p.Result.State]++
	}
	fmt.Fprintf(w, "%d part occurrences, %d candidate pairs, %d exact checks.\n\n",
		st.Occurrences, st.CandidatePairs, st.PairsComputed)
	fmt.Fprintf(w, "clear %d, contact %d, interference %d, inconclusive %d\n\n",
		counts["clear"], counts["contact"], counts["interference"], counts["inconclusive"])
	if counts["interference"]+counts["inconclusive"] == 0 {
		return
	}
	fmt.Fprintln(w, "| State | Part A | Part B | Overlap mm³ |")
	fmt.Fprintln(w, "|---|---|---|---:|")
	for _, p := range out.Pairs {
		if p.Result.State != "interference" && p.Result.State != "inconclusive" {
			continue
		}
		fmt.Fprintf(w, "| %s | %s | %s | %.3f |\n", p.Result.State, Code(OccName(a, p.A)), Code(OccName(a, p.B)), p.Result.CommonVolume)
	}
	fmt.Fprintln(w, "\nOverlap is geometry, not a verdict: modelled threads and press fits overlap on purpose.")
}

// OccName renders an occurrence path with instance names.
func OccName(a *graph.Assembly, id string) string {
	d := a.Root
	parts := []string{}
	for _, k := range strings.Split(id, "/") {
		e := a.Edges[k]
		n := e.Name
		if n == "" {
			n = a.Defs[e.Child].Name
		}
		parts = append(parts, n)
		d = e.Child
	}
	_ = d
	return strings.Join(parts, " / ")
}
