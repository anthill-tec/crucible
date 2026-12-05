// A crate with a library test and no integration test: the `integration`
// profile finds no test of its kind in it.
pub fn quadruple(n: u32) -> u32 {
    n * 4
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxd_quadruples() {
        assert_eq!(super::quadruple(2), 8);
    }
}
