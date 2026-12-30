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

  it.each([
    "One<br><br>Two",
    "One<br> <br>Two",
    "One <br />\n <br /> Two",
    "One<br>\t<br>\nTwo",
  ])("keeps the empty line of %j", (text) => {
    expect(plainText(text)).toBe("One\n\nTwo");
  });

  // As a browser shows them: the first break after a text only ends its line.
  it.each([
    ["One<br><br><section>Two</section>", "One\n\nTwo"],
    ["One<br><p>Two</p>", "One\nTwo"],
    ["<p>One<br></p>\n<p>Two</p>", "One\nTwo"],
    ["<p>One<br />\n</span></p>\n\n<p>Two</p>", "One\nTwo"],
    ["<p>One</p><br><p>Two</p>", "One\n\nTwo"],
    ["<p>One</p>\n<p><br></p>\n<p>Two</p>", "One\n\nTwo"],
    ["Roles:<br><br><ul><li>Jin</li></ul>", "Roles:\n\n• Jin"],
    [
      "Roles:<ul><li><p>Jin</p></li><li><p>Garu</p></li></ul>",
      "Roles:\n• Jin\n• Garu",
    ],
    ['One<p title="<br>">Two</p>', "One\nTwo"],
    ['<p title="<li>">One</p>', "One"],
    ["One<br></br>Two", "One\nTwo"],
  ])("counts the breaks next to the blocks of %j", (text, expected) => {
    expect(plainText(text)).toBe(expected);
  });

  it("reads no tag that is only there once another one is gone", () => {
    expect(plainText("One<<b>p>Two")).toBe("One<p>Two");
  });

  it.each([
    ["<ul><li></li></ul>", ""],
    ["<ul>\n<li>", ""],
    ["<ul><li>Jin</li><li></li></ul>", "• Jin"],
    ["<ul><li></li><li>Jin</li></ul>", "• Jin"],
    ["<ul><li></li></ul>Awards", "Awards"],
    ["<ul><li></ul>Awards", "Awards"],
  ])("puts no bullet for the empty item of %s", (text, expected) => {
    expect(plainText(text)).toBe(expected);
  });

  it.each([
    ["<ul><li><ul></ul>Outer</li></ul>", "• Outer"],
    ["<ul><li><ul><li></li></ul>Outer</li></ul>", "• Outer"],
    [
      "<ul><li>Outer<ul><li>Inner</li></ul>More</li></ul>",
      "• Outer\n• Inner\nMore",
    ],
  ])("keeps the items of the lists in %s apart", (text, expected) => {
    expect(plainText(text)).toBe(expected);
  });

  it("reads each tag once, whatever its attributes hold", () => {
    expect(plainText(`One<br title="<b x='"><br title="'>">Two`)).toBe(
      "One\n\nTwo",
    );
  });

  it("puts the cells of a table on lines of their own", () => {
    expect(
      plainText("<table><tr><th>Role</th>\n<td>Jin</td></tr></table>"),
    ).toBe("Role\nJin");
  });

  it("does not count a break named inside of one", () => {
    expect(plainText('One<br title="<br>">Two')).toBe("One\nTwo");
  });

  it("starts a line for each item of a list that closes none", () => {
    expect(plainText("Roles:<ul><li>Jin<li>Garu</ul>Awards")).toBe(
      "Roles:\n• Jin\n• Garu\nAwards",
    );
  });

  it.each([
    ["<ul compact><li>One</li></ul>", "• One"],
    ['<ol reversed start="2"><li>Two</li><li>One</li></ol>', "• Two\n• One"],
    ["One<hr noshade>Two", "One\nTwo"],
    ["<p hidden>One</p>", "One"],
  ])("reads %s, whose attribute has no value", (text, expected) => {
    expect(plainText(text)).toBe(expected);
  });

  // It runs while a page renders. Each of these took seconds when the spaces
  // were gone through again from each one of them.
  it.each([
    ["spaces", `a${" ".repeat(50_000)}b`],
    ["spaces in an unfinished tag", `a<p x=${" ".repeat(50_000)}b`],
  ])("is quick with a long run of %s", (_name, text) => {
    const start = performance.now();
    expect(plainText(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it.each([
    ["<pre>Hello</pre>", "Hello"],
    ["One<pre class='x'>Two</pre>Three", "One\nTwo\nThree"],
    ["<section>One</section><article>Two</article>", "One\nTwo"],
    ["<dl><dt>Role</dt><dd>Jin</dd></dl>", "Role\nJin"],
    [
      "<big>A</big> <cite>B</cite> <code>C</code> <del>D</del> <ins>E</ins> <mark>F</mark> <strike>G</strike> <tt>H</tt>",
      "A B C D E F G H",
    ],
  ])("knows the less common tags of %s", (text, expected) => {
    expect(plainText(text)).toBe(expected);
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
    ["Caf&eacute; &Uuml;ber &uuml;ber 5&euro;", "Café Über über 5€"],
    ["&copy; 2011 &laquo;A&raquo; &AMP; &nbsp;B", "© 2011 «A» &  B"],
    ["&lt;b&gt; is a tag", "<b> is a tag"],
    ["&amp;lt;", "&lt;"],
    ["&#99999999;&#x110000;", "&#99999999;&#x110000;"],
    ["&#xD800;&#57343;", "&#xD800;&#57343;"],
    ["&#128512;", "😀"],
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
    "&unknown; &toString;",
    "a <b or c> d",
    "One\vTwo",
    "One\v\vTwo",
  ])("leaves %j alone", (text) => {
    expect(plainText(text)).toBe(text);
  });
});
