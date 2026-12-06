package live.c;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class CTest {
    @Test
    void triples() {
        assertEquals(9, C.thrice(3));
    }
}
