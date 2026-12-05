pub fn square(n: u32) -> u32 {
    n * n
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxalone_squares() {
        assert_eq!(super::square(3), 9);
    }
}
