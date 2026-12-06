package live.d;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class DTest {
    @Test
    void quadruplesThenAddsTen() {
        assertEquals(18, D.quadruplePlusTen(2));
    }
}
