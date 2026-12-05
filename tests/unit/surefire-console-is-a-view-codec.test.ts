// `surefire-console` is a VIEW codec: held in `viewCodecs` only, never a
// report codec or a record stream codec. The stream route taking it into an
// open run's live state is proven in
// tests/integration/the-stream-route-takes-a-surefire-console-view-stream.test.ts.
import { describe, test, expect } from "bun:test";
import { codecs, isRecordStreamCodec, viewCodecs } from "../../src/codecs/index.ts";

const VIEW_CODEC = "surefire-console";

describe("surefire-console is a view codec, held in the view registry only", () => {
  test("viewCodecs holds surefire-console, stating its name and a fill method and no parse; no report registry or record stream holds it", () => {
    const codec = viewCodecs.get(VIEW_CODEC);
    expect(codec?.name).toBe(VIEW_CODEC);
    expect(typeof codec?.fill).toBe("function");
    expect(codec).not.toHaveProperty("parse");
    expect(codecs.has(VIEW_CODEC)).toBe(false);
    expect(isRecordStreamCodec(VIEW_CODEC)).toBe(false);
  });
});
