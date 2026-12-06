//go:build integration

package c

import "testing"

func TestCIntegration(t *testing.T) {
	if Negate(-7) != 7 {
		t.Fatal("c integration")
	}
}
