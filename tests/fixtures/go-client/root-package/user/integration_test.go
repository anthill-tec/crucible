//go:build integration

package user

import "testing"

func TestUserIntegration(t *testing.T) {
	if Quarter(84) != 21 {
		t.Fatal("user integration")
	}
}
