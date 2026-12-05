package b

import "testing"

func TestBUnit(t *testing.T) {
	if Quadruple(1) != 4 {
		t.Fatal("b unit")
	}
}
