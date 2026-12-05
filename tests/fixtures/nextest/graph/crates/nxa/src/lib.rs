pub fn double(n: u32) -> u32 {
    n * 2
}

#[cfg(test)]
mod tests {
    #[test]
    fn nxa_doubles() {
        assert_eq!(super::double(2), 4);
    }
}
