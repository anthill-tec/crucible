package alone

import "testing"

func TestAloneUnit(t *testing.T) {
	if Square(3) != 9 {
		t.Fatal("alone unit")
	}
}
