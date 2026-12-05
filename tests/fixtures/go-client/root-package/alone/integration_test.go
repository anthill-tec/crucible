//go:build integration

package alone

import "testing"

func TestAloneIntegration(t *testing.T) {
	if Square(4) != 16 {
		t.Fatal("alone integration")
	}
}
