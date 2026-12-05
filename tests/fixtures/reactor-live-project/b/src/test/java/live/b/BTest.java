package live.b;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class BTest {
    @Test
    void quadruples() {
        assertEquals(8, B.quadruple(2));
    }
}
