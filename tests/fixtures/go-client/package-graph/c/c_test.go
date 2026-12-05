package c

import "testing"

func TestCUnit(t *testing.T) {
	if Negate(1) != -1 {
		t.Fatal("c unit")
	}
}
