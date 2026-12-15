package match

import "math"

// assign solves the rectangular assignment problem, maximising total score.
// It returns, for each row, the assigned column or -1. Pairs below minScore are
// never assigned.
func assign(score [][]float64, minScore float64) []int {
	n := len(score)
	if n == 0 {
		return nil
	}
	m := len(score[0])
	size := n
	if m > size {
		size = m
	}
	const big = 1e9
	cost := make([][]float64, size+1)
	for i := range cost {
		cost[i] = make([]float64, size+1)
	}
	for i := 1; i <= size; i++ {
		for j := 1; j <= size; j++ {
			c := 1.0 // dummy row/column, or a pair we refuse
			if i <= n && j <= m && score[i-1][j-1] >= minScore {
				c = 1 - score[i-1][j-1]
			} else if i <= n && j <= m {
				c = big
			}
			cost[i][j] = c
		}
	}
	// Jonker-Volgenant style O(n^3) Hungarian, 1-indexed.
	u := make([]float64, size+1)
	v := make([]float64, size+1)
	p := make([]int, size+1)
	way := make([]int, size+1)
	for i := 1; i <= size; i++ {
		p[0] = i
		j0 := 0
		minv := make([]float64, size+1)
		used := make([]bool, size+1)
		for j := range minv {
			minv[j] = math.Inf(1)
		}
		for {
			used[j0] = true
			i0, delta, j1 := p[j0], math.Inf(1), 0
			for j := 1; j <= size; j++ {
				if used[j] {
					continue
				}
				cur := cost[i0][j] - u[i0] - v[j]
				if cur < minv[j] {
					minv[j], way[j] = cur, j0
				}
				if minv[j] < delta {
					delta, j1 = minv[j], j
				}
			}
			for j := 0; j <= size; j++ {
				if used[j] {
					u[p[j]] += delta
					v[j] -= delta
				} else {
					minv[j] -= delta
				}
			}
			j0 = j1
			if p[j0] == 0 {
				break
			}
		}
		for {
			j1 := way[j0]
			p[j0] = p[j1]
			j0 = j1
			if j0 == 0 {
				break
			}
		}
	}
	out := make([]int, n)
	for i := range out {
		out[i] = -1
	}
	for j := 1; j <= size; j++ {
		i := p[j]
		if i >= 1 && i <= n && j <= m && score[i-1][j-1] >= minScore {
			out[i-1] = j - 1
		}
	}
	return out
}
