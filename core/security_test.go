package core

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func securityPuzzle() map[string]any {
	return map[string]any{
		"id":            "private-security-fixture",
		"board":         map[string]any{"width": 12, "height": 12},
		"blocks":        []any{},
		"win_condition": map[string]any{"type": "position", "positions": []any{securityTarget()}},
	}
}

func securityTarget() map[string]any {
	return map[string]any{"match": map[string]any{"appearance": map[string]any{"color": "red"}}, "col": 0, "row": 0}
}

func securityBlock(id string, cells [][2]int) map[string]any {
	return map[string]any{"id": id, "cells": cells, "appearance": map[string]any{"type": "plain", "color": "red"}}
}

func securityJSON(t *testing.T, p any) []byte {
	t.Helper()
	data, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestSecurityBoundedArrayDecoding(t *testing.T) {
	for _, raw := range []string{`null`, `[]`, `[1,2]`} {
		var list boundedList[int]
		if err := json.Unmarshal([]byte(raw), &list); err != nil {
			t.Fatalf("valid array %s rejected: %v", raw, err)
		}
	}
	for _, raw := range []string{`{}`, `42`, `"array"`, `[1,"two"]`, `[1,]`, `[1] [2]`} {
		var list boundedList[int]
		if err := json.Unmarshal([]byte(raw), &list); err == nil {
			t.Fatalf("invalid array %s accepted", raw)
		}
	}
	var list boundedList[int]
	// The extra element is syntactically valid but cannot decode as an int:
	// the count guard must reject it before attempting element decoding.
	raw := `[` + strings.Repeat(`0,`, 144) + `{"never":"decode"}]`
	if err := json.Unmarshal([]byte(raw), &list); err == nil || !strings.Contains(err.Error(), "limit of 144") {
		t.Fatalf("array not bounded before excess element decoding: %v", err)
	}
	var blocks boundedList[blockJSON]
	if err := json.Unmarshal([]byte(`[{"id":"a","unexpected":true}]`), &blocks); err == nil || !strings.Contains(err.Error(), "unknown field") {
		t.Fatalf("bounded decoder lost strict nested fields: %v", err)
	}
}

func TestSecurityFormerFactorialPuzzle(t *testing.T) {
	// Eleven disjoint bent pieces have the same bounding-box origin. Twelve
	// interchangeable targets at that origin have no injective assignment.
	// The former backtracker explored 11! permutations despite this tiny JSON.
	for _, kind := range []string{"position", "adjacency"} {
		t.Run(kind, func(t *testing.T) {
			p := securityPuzzle()
			blocks := []any{}
			for i := 1; i <= 11; i++ {
				blocks = append(blocks, securityBlock(fmt.Sprint(i), [][2]int{{i, 0}, {0, i}}))
			}
			positions := make([]any, 12)
			for i := range positions {
				positions[i] = securityTarget()
			}
			p["blocks"] = blocks
			p["win_condition"] = map[string]any{"type": kind, "positions": positions}
			data := securityJSON(t, p)
			if len(data) > 4096 {
				t.Fatalf("fixture unexpectedly large: %d bytes", len(data))
			}
			result, err := LoadPuzzle(data)
			if err != nil {
				t.Fatal(err)
			}
			if result.State.CheckWin() {
				t.Fatal("one block cannot satisfy two targets")
			}
			// Positive counterpart preserves distinct-block assignment semantics.
			p["win_condition"] = map[string]any{"type": kind, "positions": positions[:11]}
			result, err = LoadPuzzle(securityJSON(t, p))
			if err != nil || !result.State.CheckWin() {
				t.Fatalf("valid assignment rejected: %v", err)
			}
		})
	}
}

func TestSecurityPositionAndTranslatedAdjacencySemantics(t *testing.T) {
	red, blue := "red", "blue"
	blocks := map[string]*Block{
		"a": {Cells: []Cell{{4, 6}, {4, 5}}, Appearance: Appearance{Color: red}},
		"b": {Cells: []Cell{{5, 5}}, Appearance: Appearance{Color: blue}},
	}
	targets := []PositionTarget{
		{Match: PhysicalMatch{Appearance: &AppearanceCriteria{Color: &red}, Shape: [][2]int{{0, 0}, {0, 1}}}, Col: 0, Row: 0},
		{Match: PhysicalMatch{Appearance: &AppearanceCriteria{Color: &blue}}, Col: 1, Row: 0},
	}
	board := Board{Width: 12, Height: 12}
	position := &PositionCondition{Positions: targets}
	adjacency := &AdjacencyCondition{Positions: targets}
	if position.Evaluate(board, blocks) || !adjacency.Evaluate(board, blocks) {
		t.Fatal("position must be absolute; adjacency must accept a single translation")
	}
	blocks["b"].Cells = []Cell{{5, 6}}
	if adjacency.Evaluate(board, blocks) {
		t.Fatal("adjacency accepted independently translated blocks")
	}
	blocks["a"].Cells = []Cell{{0, 1}, {0, 0}}
	blocks["b"].Cells = []Cell{{1, 0}}
	if !position.Evaluate(board, blocks) || !adjacency.Evaluate(board, blocks) {
		t.Fatal("absolute arrangement should satisfy both conditions using bounding-box origins")
	}
	blocks["a"].Cells = []Cell{{0, 0}, {1, 0}}
	if position.Evaluate(board, blocks) || adjacency.Evaluate(board, blocks) {
		t.Fatal("physical shape selector must not permit rotation")
	}
}

func TestSecurityMatchingAgainstExhaustiveOracle(t *testing.T) {
	// All graphs with four targets and three blocks, including empty candidate
	// lists, Hall-deficient subsets, and assignments requiring reassignment.
	ids := []string{"a", "b", "c"}
	var oracle func([][]string, int, map[string]bool) bool
	oracle = func(c [][]string, target int, used map[string]bool) bool {
		if target == len(c) {
			return true
		}
		for _, id := range c[target] {
			if !used[id] {
				used[id] = true
				if oracle(c, target+1, used) {
					return true
				}
				delete(used, id)
			}
		}
		return false
	}
	for n := 0; n <= 4; n++ {
		for graph := 0; graph < 1<<(3*n); graph++ {
			c := make([][]string, n)
			for i := range c {
				for j, id := range ids {
					if graph&(1<<(3*i+j)) != 0 {
						c[i] = append(c[i], id)
					}
				}
			}
			if got, want := assignTargets(c), oracle(c, 0, map[string]bool{}); got != want {
				t.Fatalf("graph %v: got %v, want %v", c, got, want)
			}
		}
	}
}

func TestSecurityResourceLimits(t *testing.T) {
	repeat := func(value any, n int) []any {
		values := make([]any, n)
		for i := range values {
			values[i] = value
		}
		return values
	}
	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"width below minimum", func(p map[string]any) { p["board"] = map[string]int{"width": 1, "height": 2} }},
		{"height below minimum", func(p map[string]any) { p["board"] = map[string]int{"width": 2, "height": 1} }},
		{"width over", func(p map[string]any) { p["board"] = map[string]int{"width": 13, "height": 2} }},
		{"height over", func(p map[string]any) { p["board"] = map[string]int{"width": 2, "height": 13} }},
		{"huge axes", func(p map[string]any) { p["board"] = map[string]int64{"width": 2147483647, "height": 2147483647} }},
		{"blocks", func(p map[string]any) { p["blocks"] = repeat(securityBlock("a", [][2]int{{0, 0}}), 145) }},
		{"cells", func(p map[string]any) { p["blocks"] = []any{securityBlock("a", make([][2]int, 145))} }},
		{"shape", func(p map[string]any) {
			target := securityTarget()
			target["match"] = map[string]any{"shape": make([][2]int, 145)}
			p["win_condition"] = map[string]any{"type": "position", "positions": []any{target}}
		}},
		{"position targets", func(p map[string]any) {
			p["win_condition"] = map[string]any{"type": "position", "positions": repeat(securityTarget(), 145)}
		}},
		{"adjacency targets", func(p map[string]any) {
			p["win_condition"] = map[string]any{"type": "adjacency", "positions": repeat(securityTarget(), 145)}
		}},
		{"alternatives", func(p map[string]any) {
			p["win_condition"] = map[string]any{"type": "any_of", "conditions": repeat(map[string]any{"type": "description_only"}, 33)}
			p["win_description"] = "private"
		}},
		{"aggregate targets", func(p map[string]any) {
			p["win_condition"] = map[string]any{"type": "any_of", "conditions": []any{
				map[string]any{"type": "position", "positions": repeat(securityTarget(), 72)},
				map[string]any{"type": "adjacency", "positions": repeat(securityTarget(), 73)},
			}}
		}},
		{"nested alternatives", func(p map[string]any) {
			p["win_condition"] = map[string]any{"type": "any_of", "conditions": []any{map[string]any{"type": "any_of", "conditions": []any{map[string]any{"type": "description_only"}}}}}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := securityPuzzle()
			tc.mutate(p)
			if _, err := LoadPuzzle(securityJSON(t, p)); err == nil {
				t.Fatal("oversized or invalid puzzle accepted")
			}
		})
	}

	p := securityPuzzle()
	data := securityJSON(t, p)
	exact := append(data, bytes.Repeat([]byte(" "), MaxPuzzleBytes-len(data))...)
	if _, err := LoadPuzzle(exact); err != nil {
		t.Fatalf("exact byte limit rejected: %v", err)
	}
	if _, err := LoadPuzzle(append(exact, ' ')); err == nil || !strings.Contains(err.Error(), "bytes") {
		t.Fatalf("over byte limit not rejected by byte guard: %v", err)
	}
	// The byte guard precedes even syntax decoding.
	if _, err := LoadPuzzle(bytes.Repeat([]byte("!"), MaxPuzzleBytes+1)); err == nil || !strings.Contains(err.Error(), "bytes") {
		t.Fatalf("byte guard did not precede decoding: %v", err)
	}
}

func TestSecurityMaximumValidPuzzle(t *testing.T) {
	p := securityPuzzle()
	blocks, positions := []any{}, []any{}
	cells := make([][2]int, 0, 144)
	for row := 0; row < 12; row++ {
		for col := 0; col < 12; col++ {
			cells = append(cells, [2]int{col, row})
			blocks = append(blocks, securityBlock(fmt.Sprint(len(blocks)), [][2]int{{col, row}}))
			target := securityTarget()
			target["col"], target["row"] = col, row
			positions = append(positions, target)
		}
	}
	p["blocks"] = blocks
	p["win_condition"] = map[string]any{"type": "position", "positions": positions}
	assertWon := func() {
		t.Helper()
		result, err := LoadPuzzle(securityJSON(t, p))
		if err != nil || !result.State.CheckWin() {
			t.Fatalf("maximum valid puzzle rejected: %v", err)
		}
	}
	assertWon() // 144 blocks and targets; 12x12 area.
	conditions := []any{}
	for i := 0; i < 32; i++ {
		end := i + 1
		if i == 31 {
			end = len(positions)
		}
		conditions = append(conditions, map[string]any{"type": "position", "positions": positions[i:end]})
	}
	p["win_condition"] = map[string]any{"type": "any_of", "conditions": conditions}
	assertWon() // Exactly 32 alternatives and 144 total targets.
	p["blocks"] = []any{securityBlock("full", cells)}
	target := securityTarget()
	target["match"] = map[string]any{"shape": cells}
	p["win_condition"] = map[string]any{"type": "position", "positions": []any{target}}
	assertWon() // Exactly 144 cells per block and per shape.
}

func TestSecurityReversedSelector(t *testing.T) {
	shape := make([][2]int, 100000)
	for i := range shape {
		shape[i] = [2]int{len(shape) - i - 1, 0}
	}
	p := securityPuzzle()
	target := securityTarget()
	target["match"] = map[string]any{"shape": shape}
	p["win_condition"] = map[string]any{"type": "position", "positions": []any{target}}
	if _, err := LoadPuzzle(securityJSON(t, p)); err == nil {
		t.Fatal("100000-cell reversed selector accepted")
	}
	// Exercise the selector parser itself, independently of the byte guard.
	if _, err := parsePhysicalMatch(securityJSON(t, target["match"])); err == nil {
		t.Fatal("oversized selector accepted by match parser")
	}
}

func TestSecurityNormaliseLargeReversedShape(t *testing.T) {
	cells := make([]Cell, 100000)
	for i := range cells {
		cells[i] = Cell{Col: len(cells) - i + 10, Row: 7}
	}
	original := append([]Cell(nil), cells...)
	normal := normaliseShape(cells)
	for i, cell := range normal {
		if cell != [2]int{i, 0} {
			t.Fatalf("normalised cell %d: %v", i, cell)
		}
	}
	if !reflect.DeepEqual(cells, original) {
		t.Fatal("normalisation mutated input")
	}
}
