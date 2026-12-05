package live.a;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class ATest {
    @Test
    void doubles() {
        assertEquals(4, A.twice(2));
    }
}
