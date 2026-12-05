// Package b imports package a.
package b

import "example.com/pkggraph/a"

// Quadruple answers four times n, through package a.
func Quadruple(n int) int { return a.Double(a.Double(n)) }
