//go:build integration

package a

import "testing"

func TestAIntegration(t *testing.T) {
	if Double(21) != 42 {
		t.Fatal("a integration")
	}
}
