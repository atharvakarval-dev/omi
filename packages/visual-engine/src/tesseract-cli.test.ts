import { describe, expect, it } from "vitest";
import { parseTesseractTsv } from "./tesseract-cli";

describe("local OCR output", () => {
  it("parses text regions and bounded confidence from Tesseract TSV", () => {
    const parsed = parseTesseractTsv(
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n" +
        "5\t1\t1\t1\t1\t1\t12\t30\t80\t18\t91.2\tClient\n" +
        "5\t1\t1\t1\t1\t2\t96\t30\t70\t18\t85\tManagement\n",
    );
    expect(parsed.text).toBe("Client Management");
    expect(parsed.regions).toHaveLength(2);
    expect(parsed.regions[0]).toMatchObject({
      left: 12,
      top: 30,
      confidence: 91.2,
    });
  });
});
