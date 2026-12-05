//go:build integration

package rootgraph

import "testing"

func TestRootIntegration(t *testing.T) {
	if Half(42) != 21 {
		t.Fatal("root integration")
	}
}
