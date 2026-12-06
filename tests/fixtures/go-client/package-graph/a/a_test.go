package a

import "testing"

func TestAUnit(t *testing.T) {
	if Double(2) != 4 {
		t.Fatal("a unit")
	}
}
