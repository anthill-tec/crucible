package live.d;

import live.b.B;
import live.x.X;

public final class D {
    private D() {
    }

    public static int quadruplePlusTen(int x) {
        return X.plusTen(B.quadruple(x));
    }
}
