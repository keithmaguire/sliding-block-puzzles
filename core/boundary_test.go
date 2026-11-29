package core

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestRestoreStatePreservesShapeAtomically(t *testing.T) {
	for name, cells := range map[string][]Cell{
		"rotation":   {{2, 2}, {2, 3}, {3, 3}},
		"reflection": {{2, 2}, {3, 2}, {3, 3}},
		"distortion": {{2, 2}, {4, 2}, {2, 3}},
	} {
		t.Run(name, func(t *testing.T) {
			gs := newTestState(6, 6, map[string]*Block{
				"A": {ID: "A", Movable: true, Cells: []Cell{{0, 0}, {1, 0}, {0, 1}}},
				"B": {ID: "B", Movable: true, Cells: []Cell{{5, 5}}},
			}, nil)
			original := gs.GetState()
			if !gs.TryMove("A", DirRight) {
				t.Fatal("setup move failed")
			}
			before := gs.GetState()
			history := append([]snapshot(nil), gs.history...)
			if err := gs.RestoreState(map[string][]Cell{"A": cells, "B": {{4, 5}}}, 42); err == nil {
				t.Fatal("restore accepted changed shape")
			}
			if !reflect.DeepEqual(gs.GetState(), before) || !reflect.DeepEqual(gs.history, history) {
				t.Fatal("rejected restore mutated state or history")
			}
			if !gs.Undo() || !reflect.DeepEqual(gs.GetState(), original) {
				t.Fatal("rejected restore damaged undo")
			}
		})
	}
}

func TestRestoreStateAcceptsReorderedTranslation(t *testing.T) {
	gs := newTestState(6, 6, map[string]*Block{
		"A": {ID: "A", Movable: true, Cells: []Cell{{0, 0}, {1, 0}, {0, 1}}},
	}, nil)
	original := gs.GetState()
	if !gs.TryMove("A", DirRight) {
		t.Fatal("setup move failed")
	}
	cells := []Cell{{2, 3}, {3, 2}, {2, 2}}
	if err := gs.RestoreState(map[string][]Cell{"A": cells}, 7); err != nil {
		t.Fatalf("reordered translation rejected: %v", err)
	}
	if !reflect.DeepEqual(gs.Blocks["A"].Cells, cells) || gs.MoveCount != 7 || gs.Undo() {
		t.Fatal("restore did not replace cells/count and clear history")
	}
	cells[0] = Cell{5, 5}
	if gs.Blocks["A"].Cells[0] == cells[0] {
		t.Fatal("restore retained caller-owned cells")
	}
	gs.Reset()
	if !reflect.DeepEqual(gs.GetState(), original) {
		t.Fatal("restore changed reset state")
	}
}

func TestInvalidDirectionDoesNotMutateStateOrHistory(t *testing.T) {
	for _, movement := range []string{"", "vertical", "horizontal"} {
		for _, dir := range []Direction{"", "diagonal", "UP", " right"} {
			t.Run(movement+"/"+string(dir), func(t *testing.T) {
				gs := newTestState(5, 5, map[string]*Block{
					"A": {ID: "A", Movable: true, Movement: movement, Cells: []Cell{{1, 1}}},
				}, nil)
				original := gs.GetState()
				valid := DirRight
				if movement == "vertical" {
					valid = DirDown
				}
				if !gs.TryMove("A", valid) {
					t.Fatal("setup move failed")
				}
				before := gs.GetState()
				history := append([]snapshot(nil), gs.history...)
				if gs.CanMove("A", dir) || gs.TryMove("A", dir) {
					t.Fatal("invalid direction accepted")
				}
				if !reflect.DeepEqual(gs.GetState(), before) || !reflect.DeepEqual(gs.history, history) {
					t.Fatal("invalid direction mutated state or history")
				}
				if !gs.Undo() || !reflect.DeepEqual(gs.GetState(), original) {
					t.Fatal("invalid direction damaged undo")
				}
			})
		}
	}
}

func TestLoadRequiresExplicitTargetCoordinates(t *testing.T) {
	for _, kind := range []string{"position", "adjacency"} {
		for _, coords := range []string{``, `,"row":0`, `,"col":0`, `,"col":null,"row":0`, `,"col":0,"row":null`, `,"col":null,"row":null`} {
			t.Run(kind+"/"+coords, func(t *testing.T) {
				target := `{"match":{"shape":[[0,0]]}` + coords + `}`
				positions := target
				if kind == "adjacency" {
					positions = `{"match":{"shape":[[0,0]]},"col":0,"row":0},` + target
				}
				win := fmt.Sprintf(`{"type":%q,"positions":[%s]}`, kind, positions)
				mustFail(t, minimalPuzzle(win), "requires non-null col and row")
			})
		}
	}
	position := mustLoad(t, minimalPuzzle(`{"type":"position","positions":[{"match":{"shape":[[0,0],[1,0]]},"col":0,"row":0}]}`))
	if !position.State.CheckWin() {
		t.Fatal("explicit zero position did not match")
	}
	adjacency := mustLoad(t, minimalPuzzle(`{"type":"adjacency","positions":[{"match":{"shape":[[0,0],[1,0]]},"col":0,"row":0},{"match":{"shape":[[0,0]]},"col":0,"row":1}]}`))
	if !adjacency.State.CheckWin() {
		t.Fatal("explicit zero adjacency did not match")
	}
}

func TestLoadRejectsMalformedCoordinateTuples(t *testing.T) {
	for _, tuple := range []string{`null`, `[]`, `[0]`, `[0,0,1]`, `[null,0]`, `[0,null]`, `[0.5,0]`, `[0,"0"]`, `{}`} {
		for _, field := range []string{"cells", "shape"} {
			t.Run(field+"/"+tuple, func(t *testing.T) {
				win := `{"type":"position","positions":[{"match":{"shape":[[0,0]]},"col":0,"row":0}]}`
				raw := minimalPuzzle(win)
				if field == "cells" {
					raw = strings.Replace(raw, `"cells": [[0,0],[1,0]]`, `"cells": [`+tuple+`]`, 1)
				} else {
					raw = strings.Replace(raw, `"shape":[[0,0]]`, `"shape":[`+tuple+`]`, 1)
				}
				mustFail(t, raw, "coordinate must contain exactly two")
			})
		}
	}
}
