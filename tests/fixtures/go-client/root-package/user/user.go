// Package user imports the module root's package.
package user

import "example.com/rootgraph"

// Quarter answers n halved twice, through the root package.
func Quarter(n int) int { return rootgraph.Half(rootgraph.Half(n)) }
