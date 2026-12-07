const f = n => (Math.round(n*10)/10).toString();
// November cumulative spending (budget activity), day -> total. Ends at € 2.081,09 on 18 nov.
const nov = [[1,1302.10],[2,1318],[3,1478],[4,1492],[5,1528],[6,1541],[7,1569],[8,1584],[9,1602],[10,1625],[11,1641],[12,1668],[13,1704],[14,1750.39],[15,1816.04],[16,1901.11],[17,2000.56],[18,2081.09]];
// October, same day = € 2.244,31 (=> € 163,22 minder)
const okt = [[1,1302.10],[2,1330],[3,1488],[5,1552],[7,1626],[9,1712],[11,1808],[13,1936],[15,2068],[16,2130],[18,2244.31],[20,2328],[22,2414],[24,2502],[26,2596],[28,2688],[30,2786]];
function pace(name, plotW, top, bottom, vmin, vmax, grids){
  const x = d => (d-1)*plotW/29, y = v => bottom-(v-vmin)/(vmax-vmin)*(bottom-top);
  const p = a => 'M'+a.map(([d,v])=>f(x(d))+' '+f(y(v))).join(' L');
  console.log(`== ${name}`);
  console.log('nov  ', p(nov));
  console.log('area ', p(nov)+` L${f(x(18))} ${bottom} L0 ${bottom} Z`);
  console.log('okt  ', p(okt));
  for (const g of grids) console.log('grid', g, f(y(g)));
  console.log('today x', f(x(18)), 'nov y', f(y(2081.09)), 'okt y', f(y(2244.31)));
}
pace('phone 326x124', 276, 6, 106, 1200, 2900, [1500, 2500]);
pace('desktop 468x142', 400, 10, 124, 1200, 2900, [1500, 2000, 2500]);
