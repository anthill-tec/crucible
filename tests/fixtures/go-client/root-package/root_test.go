package rootgraph

import "testing"

func TestRootUnit(t *testing.T) {
	if Half(4) != 2 {
		t.Fatal("root unit")
	}
}
