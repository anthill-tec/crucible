package user

import "testing"

func TestUserUnit(t *testing.T) {
	if Quarter(8) != 2 {
		t.Fatal("user unit")
	}
}
