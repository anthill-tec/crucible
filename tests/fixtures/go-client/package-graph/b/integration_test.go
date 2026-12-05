//go:build integration

package b

import "testing"

func TestBIntegration(t *testing.T) {
	if Quadruple(10) != 40 {
		t.Fatal("b integration")
	}
}
