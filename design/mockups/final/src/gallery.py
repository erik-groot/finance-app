# Generates design/mockups/final/index.html (gallery of all screenshots, Dutch captions).
import html, os
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'index.html')
L={'light':'Licht','dark':'Donker','light-s1':'Licht · gescrold','dark-s1':'Donker · gescrold','light-s2':'Licht · verder gescrold',
   'sheet-light':'Sheet · licht','sheet-dark':'Sheet · donker','light-full':'Hele pagina · licht (bovenkant)','dark-full':'Hele pagina · donker (bovenkant)'}
def lab(prefix, f):
    return L[f[len(prefix)+1:]]
phone=[
 ('Overzicht','o',['o-light','o-dark','o-light-s1','o-dark-s1','o-light-s2'],
  "Nu staan er twee grote gele en blauwe meldingsblokken bovenaan, een felle teal zaagtandgrafiek en vier kaarten van gelijk gewicht. Nieuw: één grafiet slab met je vermogen, een zin over de groei en een rustige maandeindelijn; de meldingen zijn samen één aandachtsrij. November rekent met dezelfde cijfers als Budget (€&nbsp;2.081,09) en zet het tempo naast oktober."),
 ('Budget','b',['b-light','b-dark','b-light-s1','b-dark-s1','b-light-s2'],
  "De huidige lijst toont tientallen rijen met grijze ‘€&nbsp;0,00’-pillen, gekleurde stippen en groepen in hoofdletters onder een teal balk. Nieuw: het bedrag op de slab met één zin over wat nog ontbreekt, een banner alleen als er iets overbesteed is, en per categorie een balk voor uitgegeven en beschikbaar. Nul is stille tekst en groepsnamen staan er zoals je ze schreef."),
 ('Categorie','c',['c-light','c-dark'],
  "Toewijzen gebeurde tot nu toe in een kale tabelcel. Nu opent een categorie als grote sheet (Budget wijkt naar achter) met beschikbaar, de opbouw, één invoerveld en snelknoppen die zeggen wat een tik doet: ‘+€&nbsp;38,00’ telt op. Het doel staat erbij als ring."),
 ('Toewijzen','tw',['tw-light','tw-dark'],
  "Nieuw: kies hoe je het geld verdeelt. Elke optie laat zien wat er bijkomt uit Klaar om toe te wijzen; een optie die niets toevoegt staat uit, met de reden. Daaronder precies wat er verandert, en één knop die het bedrag noemt."),
 ('Overbesteding dekken','dk',['dk-light','dk-dark'],
  "Dekken was een zoektocht door de tabel. Nu is het één sheet: de bron met de meeste ruimte staat al gekozen, Kleding waarschuwt dat er nog €&nbsp;59,95 onderweg is, en per bron zie je wat er daarna overblijft."),
 ('Transacties','t',['t-light','t-dark','t-light-s1'],
  "De huidige lijst heeft initialen in gekleurde vakjes, regels die halverwege afbreken met ‘…’ en drie filterknoppen naast elkaar. Nieuw: emoji-tegels in een vaste kolom, één regel per begunstigde, zoeken met één filterknop en een rij voor de 10 zonder categorie. Overboekingen tellen niet mee in het dagtotaal, ‘in behandeling’ wel (cursief)."),
 ('Transactie','td',['td-light','td-dark'],
  "Een transactie opent nu als sheet: bedrag groot, datum en rekening eronder, en daaronder categorie, splitsen, overboeking en notitie. Technische details blijven dicht tot je ze nodig hebt; de lijst blijft gedimd zichtbaar."),
 ('Splitsen','sp',['sp-light','sp-dark'],
  "Splitsen verdeelt een bon over bestaande categorieën. Eén rustige verdeelbalk in plaats van gekleurde stippen, bedragen in capsulevelden, ‘Alles verdeeld’ als gewone eindtoestand en ‘Gereed’ rechtsboven. ‘Onthoud deze verdeling’ maakt er een regel van."),
 ('Rapporten','r',['r-light','r-dark','r-light-s1'],
  "Nu: tabbladen die buiten beeld lopen, drie losse gemiddeldekaarten en een brede maandtabel die rechts wordt afgekapt. Nieuw: één periodeknop, In, Uit en Netto samen in één kaart met een zin, en rapportkaarten met een voorproefje die elk naar een eigen pagina gaan. Inkomsten zijn rustig groen, uitgaven grijs, de nettolijn blauw."),
 ('Uitgaven per categorie','rd',['rd-light','rd-dark'],
  "Het detailscherm gebruikt dezelfde periodeknop als Rapporten. Een donut met gedempte categoriekleuren en directe labels, daaronder alle categorieën per groep. Lange namen lopen door op een tweede regel in plaats van af te breken."),
 ('Rekeningen','k',['k-light','k-dark','k-light-s1','k-dark-s1'],
  "De huidige rekeningenlijst kleurt elke rekening met een streepje en plakt badges als ‘8 dagen oud’ en ‘geschat’ erbij. Nieuw: neutrale tegels, het rekeningnummer als stil detail, groepen per soort en één uitleg bij ‘saldo geschat’. De laatste synchronisatie staat één keer onderaan, overal met dezelfde tijd."),
 ('Meer','m',['m-light','m-dark','m-light-s1','m-dark-s1'],
  "Was: teal pictogrammen en kaarten met kopjes erin, met uitleg onder elke rij. Nieuw: rustige gegroepeerde lijsten zoals in iOS-Instellingen, de status van de bankkoppeling direct eronder en ‘Bedragen verbergen’ als schakelaar. Geen knoppen bovenin: op dit scherm staan geen bedragen."),
 ('Weergave','w',['w-light','w-dark'],
  "Nieuw scherm: kleine voorbeelden laten zien wat Glas Helder, Getint en Uit met de tabbalk doen, met een vinkje bij je keuze. Daaronder de privacyschakelaar, met uitleg over het oog bovenin."),
]
desk=[
 ('Overzicht op desktop','do',['do-light','do-dark'],
  "Op desktop rekte de app de telefoonkaarten uit naast een witte zijbalk. Nieuw: een zwevende grafiet zijbalk, twee kolommen (vermogen, rekeningen en recent links; aandacht, november en grootste uitgaven rechts) en precies dezelfde cijfers als op de telefoon."),
 ('Budget op desktop','db',['db-light','db-dark','db-light-s1'],
  "De huidige desktoptabel is één lange lijst met grijze nul-pillen, stippen en een zijpaneel met kleine hoofdletterkopjes. Nieuw: per categorie een balk en een zin, de gekozen rij bewerk je direct in een capsuleveld, en rechts staat een inspector met beschikbaar, doel, snelknoppen en notitie die blijft staan tijdens het scrollen."),
]
kit=('Componenten','kit',['kit-sheet-light','kit-sheet-dark','kit-light-full','kit-dark-full'],
  "Alle gedeelde bouwstenen op één pagina (kit.css): knoppen, velden, snelknoppen, keuzerijen, ring, verdeelbalk, lijsten en de sheet. Elk scherm hierboven is uit deze onderdelen opgebouwd, dus licht, donker en tekstgrootte gedragen zich overal hetzelfde. Bronnen: design/DESIGN.md, design/brief.md en KIT.md.")
PW,PH=200,433
def shot(f,prefix,crop=False):
    cls='ph crop' if crop else 'ph'
    return f'<figure class="{cls}"><img src="shots/{f}.png" width="{PW}" height="{PH}" alt="{html.escape(lab(prefix,f))}" loading="eager"><figcaption><b>{lab(prefix,f)}</b><span>{f}.png</span></figcaption></figure>'
parts=[]
def group(g, crop_full=False):
    title,prefix,files,cap=g
    figs=''.join(shot(f,prefix,crop=crop_full and f.endswith('-full')) for f in files)
    if len(files)==2:
        return f'''<section class="blk side"><div class="txt"><h3>{title}</h3><p>{cap}</p></div><div class="shots two">{figs}</div></section>'''
    return f'''<section class="blk"><h3>{title}</h3><p class="cap">{cap}</p><div class="shots">{figs}</div></section>'''
body=[]
body.append('''<header class="blk top">
  <p class="eyebrow">Financiën · nieuw ontwerp</p>
  <h1>Grafiet &amp; Papier</h1>
  <p class="lede">Definitieve mockups voor de telefoon en de desktop, elk scherm in licht en donker. Onder elke kop staat in een paar zinnen wat er beter is dan in de huidige app.</p>
  <ul class="facts"><li><b>Papier</b> voor inhoud, <b>glas</b> alleen voor de tabbalk en de knoppen bovenin</li><li>Eén grafiet slab op Overzicht en Budget</li><li>Uitgaven in inkt, inkomsten rustig groen, kleur alleen waar actie nodig is</li><li>Fictieve cijfers die overal kloppen · “vandaag” is woensdag 18 november 2026</li></ul>
</header>''')
body.append('<h2 class="chapter blk-chapter">Telefoon</h2>')
for g in phone: body.append(group(g))
body.append('<h2 class="chapter blk-chapter">Desktop</h2>')
for title,prefix,files,cap in desk:
    first=f'<figure class="dk"><img src="shots/{files[0]}.png" width="880" height="550" alt="{lab(prefix,files[0])}"><figcaption><b>{lab(prefix,files[0])}</b><span>{files[0]}.png</span></figcaption></figure>'
    body.append(f'<section class="blk"><h3>{title}</h3><p class="cap">{cap}</p>{first}</section>')
    for f in files[1:]:
        body.append(f'<section class="blk"><figure class="dk"><img src="shots/{f}.png" width="880" height="550" alt="{lab(prefix,f)}"><figcaption><b>{lab(prefix,f)}</b><span>{f}.png</span></figcaption></figure></section>')
body.append('<h2 class="chapter blk-chapter">Bouwstenen</h2>')
body.append(group(kit, crop_full=True))
page=f'''<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1200">
<meta name="color-scheme" content="light">
<title>Galerij · Grafiet &amp; Papier</title>
<!-- Gallery of all final mockup screenshots (paper, Dutch). Generated by src/gallery.py.
     A small script pushes every block that would straddle a 1600px boundary to the next one, so the page renders cleanly in
     1200×1600 parts (index.html@0, @1600, @3200, …). -->
<style>
:root{{--bg:#F3F1EC;--surface:#FDFCFA;--sunken:#ECE9E3;--hair:rgba(41,35,27,.10);--ink:#1F1E1B;--ink-2:#64605A;--ink-3:#6F6A63;--accent:#3E5C86;
  --gr:#2A2926;--gr-top:#36342F;--on-gr:#F5F2EC;--on-gr-2:#C3BDB3;
  --font:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,"Segoe UI",Roboto,sans-serif;--display:ui-rounded,"SF Pro Rounded",-apple-system,system-ui,sans-serif}}
*{{box-sizing:border-box}}
html{{background:var(--bg)}}
body{{margin:0;width:1200px;padding:0 48px;display:flow-root;background:var(--bg);color:var(--ink);font-family:var(--font);-webkit-font-smoothing:antialiased}}
h1,h2,h3,p,ul{{margin:0}}
.top{{padding:64px 0 8px}}
.eyebrow{{font:600 22px/28px var(--font);color:var(--ink-2)}}
h1{{font:700 76px/84px var(--font);letter-spacing:-.02em;margin-top:6px}}
.lede{{font:400 28px/40px var(--font);color:var(--ink-2);margin-top:16px;max-width:1000px}}
.facts{{list-style:none;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:12px 24px;margin-top:28px}}
.facts li{{background:var(--surface);border-radius:22px;padding:18px 22px;font:400 23px/32px var(--font);color:var(--ink-2);box-shadow:0 1px 2px rgba(45,35,20,.04),0 0 0 .5px rgba(45,35,20,.05)}}
.facts b{{color:var(--ink);font-weight:600}}
.chapter{{display:flex;align-items:center;gap:18px;font:700 26px/32px var(--font);color:var(--on-gr);background:linear-gradient(180deg,var(--gr-top),var(--gr));
  border-radius:20px;padding:16px 26px;margin-top:56px;box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 14px 30px -16px rgba(30,25,15,.45)}}
.blk{{margin-top:48px}}
h3{{font:700 44px/52px var(--font);letter-spacing:-.01em}}
.cap{{font:400 26px/38px var(--font);color:var(--ink-2);margin-top:10px;max-width:1104px}}
.shots{{display:grid;grid-template-columns:repeat(5,{PW}px);gap:28px 26px;margin-top:24px}}
.side{{display:grid;grid-template-columns:minmax(0,1fr) {2*PW+26}px;gap:48px;align-items:start}}
.side .txt{{padding-top:6px}}
.side p{{font:400 26px/38px var(--font);color:var(--ink-2);margin-top:12px}}
.shots.two{{grid-template-columns:repeat(2,{PW}px);gap:26px;margin-top:0}}
figure{{margin:0}}
.ph img{{display:block;width:{PW}px;height:{PH}px;border-radius:24px;background:var(--sunken);object-fit:cover;object-position:top;
  box-shadow:0 0 0 1px rgba(41,35,27,.10),0 18px 36px -18px rgba(40,30,15,.35)}}
.ph.crop{{position:relative}}
.ph.crop::after{{content:"";position:absolute;left:0;right:0;top:{PH-90}px;height:90px;border-radius:0 0 24px 24px;pointer-events:none;
  background:linear-gradient(transparent,rgba(243,241,236,.85))}}
figcaption{{display:flex;flex-direction:column;gap:2px;margin-top:12px;padding-left:4px}}
figcaption b{{font:600 19px/25px var(--font)}}
figcaption span{{font:400 15px/20px ui-monospace,"SF Mono",Menlo,monospace;color:var(--ink-3)}}
.dk{{display:flex;align-items:flex-end;gap:24px;margin-top:22px}}
.dk img{{display:block;flex:none;width:880px;height:550px;border-radius:16px;box-shadow:0 0 0 1px rgba(41,35,27,.10),0 22px 44px -22px rgba(40,30,15,.35)}}
.blk > .dk:first-child{{margin-top:0}}
.src{{font:400 20px/30px var(--font);color:var(--ink-3);margin-top:18px}}
.foot p{{font:400 22px/32px var(--font);color:var(--ink-3);max-width:1000px}}
</style>
</head>
<body>
{chr(10).join(body)}
<script>
/* pagination: keep every block inside one 1200×1600 part */
(()=>{{
  const P=1600, PAD=56;
  const blocks=[...document.querySelectorAll('.blk, .blk-chapter')];
  for (let i=0;i<blocks.length;i++){{
    const b=blocks[i];
    // a chapter heading travels with the block after it
    const unit=b.classList.contains('blk-chapter') && blocks[i+1] ? [b,blocks[i+1]] : [b];
    const top=b.getBoundingClientRect().top+scrollY;
    const last=unit[unit.length-1];
    const bottom=last.getBoundingClientRect().bottom+scrollY;
    if (bottom-top > P-2*PAD) continue;
    const startPart=Math.floor(top/P), endPart=Math.floor((bottom-1+PAD/2)/P);
    if (startPart!==endPart){{
      const target=(startPart+1)*P+PAD;
      const cur=parseFloat(getComputedStyle(b).marginTop)||0;
      b.style.marginTop=(cur+target-top)+'px';
    }}
    if (unit.length===2) i++;
  }}
  const h=document.documentElement.scrollHeight;
  document.body.style.minHeight=(Math.ceil(h/P)*P)+'px';
}})();
</script>
</body>
</html>
'''
open(OUT,'w').write(page)
print('ok', len(page))
