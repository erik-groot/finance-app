import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XmlError, allAt, at, decodeEntities, findAll, parseXml, textAt, toPlain } from '../../server/import/xml.ts';

test('namespaces, attributes, entities, CDATA, comments and the declaration', () => {
  const [root] = parseXml(`﻿<?xml version="1.0" encoding="UTF-8"?>
<!-- leading comment -->
<ns:Doc xmlns:ns="urn:test" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <ns:Amt Ccy="EUR" ns:extra='a &amp; b'>12.34</ns:Amt>
  <ns:Txt>A &amp; B &lt;c&gt; &quot;d&quot; &apos;e&apos; &#233;&#x20AC;<!-- inner --> <![CDATA[<raw> & stuff]]></ns:Txt>
  <ns:Empty/>
  <ns:Empty />
</ns:Doc>`);
  assert.equal(root.name, 'Doc');
  assert.deepEqual(root.attrs, {}); // xmlns declarations are dropped
  const amt = at(root, 'Amt')!;
  assert.deepEqual(amt.attrs, { Ccy: 'EUR', extra: 'a & b' });
  assert.equal(amt.text, '12.34');
  assert.equal(textAt(root, 'Txt'), 'A & B <c> "d" \'e\' é€ <raw> & stuff');
  assert.equal(allAt(root, 'Empty').length, 2);
  assert.equal(textAt(root, 'Empty'), null);
  assert.equal(textAt(root, 'Missing/Path'), null);
});

test('decodeEntities leaves unknown and invalid references alone', () => {
  assert.equal(decodeEntities('&nbsp; &#0; &#xD800; &amp;amp;'), '&nbsp; &#0; &#xD800; &amp;');
});

test('a DOCTYPE is skipped and declared entities are never expanded', () => {
  const [root] = parseXml(`<?xml version="1.0"?>
<!DOCTYPE r [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> <!ENTITY lol "lol>lol"> ]>
<r><a>&xxe;&lol;</a></r>`);
  assert.equal(textAt(root, 'a'), '&xxe;&lol;');
});

test('malformed documents throw XmlError', () => {
  const bad = [
    '<a><b></a></b>',
    '<a><b></b>',
    '<a>text</a>trailing',
    '<a attr=noquotes></a>',
    '<a><!-- never closed </a>',
    '</a>',
    '',
    'just text',
    '<a><![CDATA[open</a>',
  ];
  for (const xml of bad) assert.throws(() => parseXml(xml), XmlError, JSON.stringify(xml));
});

test('very deep nesting is rejected instead of exhausting the stack', () => {
  const deep = '<a>'.repeat(300) + '</a>'.repeat(300);
  assert.throws(() => parseXml(deep), /Te diep/);
});

test('several root elements are tolerated', () => {
  const roots = parseXml('<a>1</a>\n<a>2</a>');
  assert.deepEqual(roots.map((r) => r.text), ['1', '2']);
});

test('findAll and toPlain', () => {
  const [root] = parseXml('<R><S><T Ccy="EUR">1</T></S><S><T>2</T><U>x</U></S><Skip><T>3</T></Skip></R>');
  assert.equal(findAll(root, 'T').length, 3);
  assert.deepEqual(toPlain(root, new Set(['Skip'])), {
    S: [{ T: { '@Ccy': 'EUR', '#text': '1' } }, { T: '2', U: 'x' }],
  });
});
