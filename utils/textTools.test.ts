import { plainText } from "./textTools";

describe("plainText", () => {
  // The biography from issue #1306, shortened.
  it("turns a biography in HTML into readable lines", () => {
    expect(
      plainText(
        `<p><strong>Awards:</strong> Best Supporting Actor (2011)</p>
<p><a href="https://example.com/profile.html">Profile</a></p>
<p><strong>Roles:</strong><span class='markdown_spoiler'><span><br />
• Sakai Jin<br />
• Garu<br />
</span></span></p>`,
      ),
    ).toBe(
      "Awards: Best Supporting Actor (2011)\nProfile\nRoles:\n• Sakai Jin\n• Garu",
    );
  });

  it("puts a list on lines of its own", () => {
    expect(plainText("Roles:<ul><li>Jin</li><li>Garu</li></ul>")).toBe(
      "Roles:\n• Jin\n• Garu",
    );
  });

  it("keeps what a rule separates apart and drops a picture", () => {
    expect(plainText('One<hr>Two <img src="a.jpg" />')).toBe("One\nTwo");
  });

  it.each([
    ["Tom &amp; Jerry", "Tom & Jerry"],
    ["It&#39;s &quot;fine&quot;", 'It\'s "fine"'],
    ["caf&#xE9;", "café"],
    ["It&rsquo;s here&hellip;", "It’s here…"],
    [
      "&ldquo;Yes&rdquo; &ndash; &lsquo;no&rsquo; &mdash; maybe",
      "“Yes” – ‘no’ — maybe",
    ],
    ["&lt;b&gt; is a tag", "<b> is a tag"],
    ["&amp;lt;", "&lt;"],
    ["&#99999999;&#x110000;", "&#99999999;&#x110000;"],
  ])("decodes %s", (text, expected) => {
    expect(plainText(text)).toBe(expected);
  });

  it("reads a tag to its end when an attribute holds a >", () => {
    expect(plainText('See <a title="A > B" href="/x">the list</a>.')).toBe(
      "See the list.",
    );
  });

  it.each([
    "Two lines.\n\nWith a gap between them.",
    "stop if x<p and y>0",
    "if a < b and c > d",
    "I <3 you",
    "The agent known as <redacted> is back.",
    "R&D; AT&T",
  ])("leaves %j alone", (text) => {
    expect(plainText(text)).toBe(text);
  });
});
