# Epic and Ikon resort tracker

[Coverage totals](#coverage-by-pass) · [Playable resort map audits](#playable-resort-map-audits) · [Mapped slope checks](#mapped-slopes-and-rider-checks) · [Epic list](#epic) · [Ikon list](#ikon) · [Bonus Mountains](#ikon-bonus-mountains) · [Individual ski areas](#ski-areas-within-a-destination)

Season **2026/27**. Pass membership last checked **November 26, 2026**. Each destination on the full Epic or Ikon season pass gets one row, including limited-access partners. Ikon Bonus Mountains have their own subtotal. A destination such as Hakuba Valley counts once in the totals. Its individual ski areas appear in the last table. [Epic season access](https://www.epicpass.com/pass-results/college.aspx) · [Epic partners](https://www.epicpass.com/regions/partner-resorts.aspx) · [Ikon season access](https://www.ikonpass.com/en/shop-passes/ikon-pass) · [Ikon Bonus Mountains](https://www.ikonpass.com/en/bonus-mountain-program)

| Local status | What you can do in the simulator | Next edit |
| --- | --- | --- |
| **Playable** | Ride a mapped lift and trail in a modeled sector. | Open its import report below and reconcile operator lift and trail names with the map. |
| **Mapped lap** | Ski a surveyed descent that passes the solo and eight-rider return tests. | Check trail and lift names against the operator’s inventory. |
| **Mapped descent** | Ski a rated line on real elevation data. | Resolve the mapped access or rider replay before promising a return lap. |
| **Linked ski area** | Open the named sector on an existing mountain map. | Keep the sector link in sync with its source geometry. |
| **Choose area** | Pick the ski area to ride within the destination. | Check each member’s status below. |
| **Playable areas** | Ride a member area from its own entry. | Verify the remaining areas and the destination entry. |
| **Terrain guide** | Explore the elevation and designated winter-sports area. | Obtain verified downhill and lift paths to enable riding. |
| **Weather only** | Find the destination or its member areas in the weather directory. | Import trail, lift and terrain data, then verify a return lap. |
| **Missing** | No matching entry for the destination or its areas. | Verify the location and add its forecast manifest using the roster ID. |
| **Review** | The import is unavailable or the catalog pass tag needs review. | Fix the manifest and rerun the import. |

Coverage describes the local app. Operator names without a match may be aliases, lifts or trails that need geometry, or listings outside the modeled sector. The public live-weather beta and the evidence for snow accuracy are tracked separately. [Public rollout](forecast-delivery.md) · [Snow validation](conditions-validation.md) · [Map coverage](resort-map-coverage.md)

The normal resort import refreshes these tables. After a pass operator announces a membership change, update the [season roster](../config/pass-resorts.tsv), revise the review date and sources above, and run `pnpm resort:tracker`. [Resort onboarding](resort-onboarding.md)

<!-- generated coverage -->

## Coverage by pass

| Pass | Destinations | Playable | Mapped lap | Choose area |
| --- | ---: | ---: | ---: | ---: |
| Epic | 59 | 20 | 31 | 8 |
| Ikon | 78 | 28 | 36 | 14 |
| Ikon Bonus Mountains | 14 | 0 | 14 | 0 |
| Total | 151 | 48 | 81 | 22 |

## Playable resort map audits

| Pass | Resort | Unmatched names in the latest operator inventory |
| --- | --- | --- |
| Epic | Afton Alps | [Review 5 lift / 6 trail names](../config/resorts/reports/epic-afton-alps-mn.json) |
| Epic | Beaver Creek | [Review 9 lift / 57 trail names](../config/resorts/reports/epic-beaver-creek-co.json) |
| Epic | Breckenridge | [Review 5 lift / 112 trail names](../config/resorts/reports/epic-breckenridge-co.json) |
| Epic | Crested Butte | [Review 0 lift / 82 trail names](../config/resorts/reports/epic-crested-butte-co.json) |
| Epic | Fernie Alpine Resort | [Review 4 lift / 30 trail names](../config/resorts/reports/epic-fernie-alpine-resort-bc.json) |
| Epic | Heavenly | [Review 19 lift / 43 trail names](../config/resorts/reports/heavenly-tahoe.json) |
| Epic | Keystone | [Review 4 lift / 25 trail names](../config/resorts/reports/epic-keystone-co.json) |
| Epic | Kicking Horse | [Review 1 lift / 99 trail names](../config/resorts/reports/epic-kicking-horse-bc.json) |
| Epic | Kirkwood | [Review 13 lift / 39 trail names](../config/resorts/reports/kirkwood-tahoe.json) |
| Epic | Mount Snow | [Review 0 lift / 2 trail names](../config/resorts/reports/epic-mount-snow-vt.json) |
| Epic | Nakiska | [Review 0 lift / 22 trail names](../config/resorts/reports/epic-nakiska-ab.json) |
| Epic | Northstar | [Review 8 lift / 21 trail names](../config/resorts/reports/northstar-tahoe.json) |
| Epic | Okemo | [Review 3 lift / 6 trail names](../config/resorts/reports/epic-okemo-vt.json) |
| Epic | Park City | [Review 15 lift / 62 trail names](../config/resorts/reports/epic-park-city-ut.json) |
| Epic | Rusutsu Resort | [Review 10 lift / 9 trail names](../config/resorts/reports/rusutsu-jp.json) |
| Epic | Stevens Pass | [Review 0 lift / 13 trail names](../config/resorts/reports/epic-stevens-pass-wa.json) |
| Epic | Stowe | [Review 1 lift / 11 trail names](../config/resorts/reports/epic-stowe-vt.json) |
| Epic | Vail | [Review 7 lift / 110 trail names](../config/resorts/reports/epic-vail-co.json) |
| Epic | Whistler Blackcomb | [Review 10 lift / 128 trail names](../config/resorts/reports/whistler-bc.json) |
| Epic | Wildcat | [Review 1 lift / 7 trail names](../config/resorts/reports/epic-wildcat-nh.json) |
| Ikon | Alpental | [Review 2 lift / 5 trail names](../config/resorts/reports/ikon-snq-alp.json) |
| Ikon | Arapahoe Basin | [Review 0 lift / 50 trail names](../config/resorts/reports/ikon-aba.json) |
| Ikon | Aspen Highlands | [Review 0 lift / 71 trail names](../config/resorts/reports/ikon-asn-hil.json) |
| Ikon | Aspen Mountain | [Review 0 lift / 47 trail names](../config/resorts/reports/ikon-asn-ajax.json) |
| Ikon | Bear Mountain | [Review 2 lift / 6 trail names](../config/resorts/reports/ikon-bbm-bm.json) |
| Ikon | Big Sky Resort | [Review 21 lift / 74 trail names](../config/resorts/reports/ikon-big.json) |
| Ikon | Blue Mountain | [Review 0 lift / 18 trail names](../config/resorts/reports/ikon-blm.json) |
| Ikon | Boyne Mountain | [Review 0 lift / 16 trail names](../config/resorts/reports/ikon-bmr.json) |
| Ikon | Brighton | [Review 2 lift / 26 trail names](../config/resorts/reports/ikon-bri.json) |
| Ikon | Buttermilk | [Review 1 lift / 13 trail names](../config/resorts/reports/ikon-asn-btm.json) |
| Ikon | Copper Mountain | [Review 2 lift / 43 trail names](../config/resorts/reports/ikon-cop.json) |
| Ikon | Crystal Mountain Resort | [Review 1 lift / 31 trail names](../config/resorts/reports/ikon-crm.json) |
| Ikon | Cypress Mountain | [Review 4 lift / 16 trail names](../config/resorts/reports/cypress-bc.json) |
| Ikon | Furano Ski Resort | [Review 2 lift / 18 trail names](../config/resorts/reports/furano-jp.json) |
| Ikon | June Mountain | [Review 1 lift / 13 trail names](../config/resorts/reports/june-ca.json) |
| Ikon | Loon Mountain | [Review 4 lift / 5 trail names](../config/resorts/reports/ikon-loo.json) |
| Ikon | Mammoth Mountain | [Review 14 lift / 112 trail names](../config/resorts/reports/mammoth-ca.json) |
| Ikon | Niseko United | [Review 3 lift / 4 trail names](../config/resorts/reports/niseko-jp.json) |
| Ikon | Palisades Tahoe | [Review 9 lift / 157 trail names](../config/resorts/reports/palisades-tahoe.json) |
| Ikon | Schweitzer | [Review 0 lift / 48 trail names](../config/resorts/reports/ikon-szm.json) |
| Ikon | Snow Summit | [Review 2 lift / 12 trail names](../config/resorts/reports/ikon-bbm-ss.json) |
| Ikon | Snow Valley | [Review 1 lift / 4 trail names](../config/resorts/reports/ikon-svmr.json) |
| Ikon | Snowmass | [Review 4 lift / 44 trail names](../config/resorts/reports/ikon-asn-sm.json) |
| Ikon | Snowshoe Mountain | [Review 3 lift / 10 trail names](../config/resorts/reports/ikon-sno.json) |
| Ikon | Solitude Mountain Resort | [Review 2 lift / 43 trail names](../config/resorts/reports/ikon-sol.json) |
| Ikon | Steamboat | [Review 5 lift / 19 trail names](../config/resorts/reports/ikon-sb.json) |
| Ikon | Stratton | [Review 2 lift / 9 trail names](../config/resorts/reports/ikon-str.json) |
| Ikon | Sugarbush Resort | [Review 2 lift / 11 trail names](../config/resorts/reports/ikon-sug.json) |
| Ikon | Sugarloaf | [Review 4 lift / 80 trail names](../config/resorts/reports/ikon-slf.json) |
| Ikon | Sunday River | [Review 1 lift / 25 trail names](../config/resorts/reports/ikon-srv.json) |
| Ikon | The Highlands | [Review 2 lift / 13 trail names](../config/resorts/reports/ikon-bhr.json) |
| Ikon | The Summit at Snoqualmie | [Review 0 lift / 19 trail names](../config/resorts/reports/ikon-snq.json) |
| Ikon | Tremblant | [Review 5 lift / 38 trail names](../config/resorts/reports/ikon-trb.json) |
| Ikon | Winter Park Resort | [Review 6 lift / 44 trail names](../config/resorts/reports/ikon-wp.json) |
| Ikon | Zao Onsen Ski Resort | [Review 3 lift / 12 trail names](../config/resorts/reports/zao-onsen-jp.json) |

## Mapped slopes and rider checks

Each entry opens in the shared simulator. The route shown is the featured descent. The map contains additional surveyed features. The rider check follows the descent and reboards the lift with one and eight simulated riders.

| Resort or ski area | Featured descent | Rider check |
| --- | --- | --- |
| 3 Peaks Dolomites | Giro delle Cime, Stiergarten - Orto del Toro, Stiergarten, Orto del Toro | Passed |
| Alpe Cimbra | Dosso del gallo | Passed |
| Alpe Lusia – San Pellegrino | Lago Cavia | Passed |
| Alpensia Ski Resort | Eco | Passed |
| Alpine Meadows | Werner's Schuss → East Runout | Passed |
| Alpine Valley | Mainstreet | Passed |
| Alta Badia | La Crusc | Passed |
| Alta Ski Area | High Traverse → Alf's High Rustler → Lower Rustler | Passed |
| Alyeska Resort | Blueberry Hill | Passed |
| Andermatt-Sedrun | Steilstufe → Platten | Passed |
| APPI Resort | オオタカ, Otaka → Unnamed mapped run | Passed |
| Arabba/Marmolada | Sellaronda Arancione, Sellaronda orange → Sellaronda Arancione, Sellaronda orange, Salere → Fodoma → Sellaronda Arancione, Sellaronda orange, Portados | Passed |
| Arai Mountain Resort | 妙高ロングラン → タテガミ → 六本木ロード | Passed |
| Attitash | Upper Saco → Upper Ptarmigan → Middle Ptarmigan | Passed |
| Banff Sunshine | Ecstasy → The Shoulder → Bushwackers → Miss Gratz | Passed |
| Beidahu Ski Resort | D14青云大道 → D25 | Passed |
| Big Boulder | Hickory Run | Passed |
| Blue Mountain Resort | Skytop → Razor's Edge → Home Stretch | Passed |
| Boston Mills | Buttermilk | Passed |
| Brandywine | Outer Limits | Passed |
| Bruson | La Pasay → Moneyeu → Moneyeu, Pissevache | Passed |
| Buck Hill | Milk Run | Passed |
| Caberfae Peaks | Canyon | Passed |
| Camelback Resort | Cliffhanger → Nile Mile | Passed |
| Cervino Ski Paradise | Baby Cretaz | Passed |
| Chamonix Mont-Blanc Valley | François Bonlieu → Retour Flégère | Passed |
| Civetta | Unnamed mapped run → Cristelin → Foppe | Passed |
| Coronet Peak | M1 → Sugar's Run → Pro Am | Passed |
| Cortina d’Ampezzo | Super8, Gebirgsjäger - Grande Guerra CCW, Gebirgsjäger-Skitour entgegen dem Uhrzeigersinn, First World War ski tour counterclockwise, Grande Guerra in senso antiorario, Gebirgsjäger - Grande Guerra CW, Gebirgsjäger-Skitour im Uhrzeigersinn, First World War ski tour clockwise, Grande Guerra in senso orario, Nuvolau → Gebirgsjäger - Grande Guerra CW, Gebirgsjäger-Skitour im Uhrzeigersinn, First World War ski tour clockwise, Grande Guerra in senso orario, Nuvolau | Passed |
| Corvatsch / Furtschellas | Curtinella Run → Chastelets unten → Unnamed mapped run | Passed |
| Corviglia / Piz Nair | Corviglia Run | Passed |
| Courchevel | Col de la Loze → Dou des Lanches | Passed |
| Courmayeur Mont Blanc | Lavechon → Checrouit → Pra Neyron | Passed |
| Cranmore Mountain Resort | Split Decision → Middle → North Slope | Passed |
| Crans-Montana | Piste Nationale → Ancienne Nationale | Passed |
| Crotched | Blastoff → Pluto's Plunge → Shooting Star | Passed |
| Crystal Ridge | Whitnall Way | Passed |
| Deer Valley Resort | Lost Boulder | Passed |
| Devil’s Head Resort | Cyclops | Passed |
| Diavolezza / Lagalb | Firn | Passed |
| Disentis | Coligiaziun ost → Cuolm da Vi → Parlets | Passed |
| Dollar Mountain | New Bowl | Passed |
| Eden Valley Resort | 중급(새턴) → 메인 | Passed |
| Eldora Mountain Resort | Corona | Passed |
| Elysian Gangchon | Deer | Descent only |
| Falls Creek | Day's End → Stiletto → Broadway | Passed |
| Folgarida-Marilleva | Orti → Nera Marilleva → Panciana | Passed |
| Galtür | 19 → 10 | Passed |
| Giant Ski Area | ジャイアントゲレンデ, Giant Gelende → ジャイアント七曲りコース, Giant Nanamagari Course | Passed |
| Giants Ridge Recreation Area | Calgary → Sarajevo | Passed |
| Grands Montets | Combes | Passed |
| Grandvalira | La Font → Seig | Passed |
| Grandvalira Resorts Andorra | La Font → Seig | Passed |
| Granite Peak Resort | Main Event | Passed |
| Grouse Mountain | Heaven's Sake → Inferno | Passed |
| Hakuba 47 | Unnamed mapped run | Passed |
| Hakuba Cortina | 稗田山間コース, Mt Hieda Forest Course → 稗田コース1, Mt. Hieda Course 1 | Passed |
| Hakuba Goryu | Unnamed mapped run | Passed |
| Hakuba Happo One | リーゼンスラロームコース → 兎平ゲレンデ | Passed |
| Hakuba Iwatake | ViewC | Passed |
| Hakuba Norikura | ハイウエイコース, Highway Course → カモシカコース, Kamoshika Course | Passed |
| Hakuba Sanosaka | パラダイスダウンヒル | Passed |
| Hasuike Ski Area | 蓮池Aコース, Hasuike A Course → Unnamed mapped run | Passed |
| Hidden Valley | Ice Man's Ridge → Gold Rush | Passed |
| Hidden Valley | Barracuda → Comet | Passed |
| Higashidateyama Ski Area | 東館山オリンピックコース, Higashitateyama Olympic Course | Descent only |
| High1 Resort | 빅토리아1, Victoria1 → 빅토리아2, Victoria2 → 제우스2, Zeus2 | Passed |
| Hintertux | Eissattel → Tuxer Fernerhaus → 3 | Passed |
| Hochfügen-Hochzillertal | 10 → Gilfert, Pfaffenbichl → Gilfert, Pfaffenbichl, 8er Jet Berg zu Tal | Passed |
| Hoppo Bunadaira Ski Area | ブナ平ゲレンデ | Passed |
| Hunter Mountain | Way In → Way Out → Twilight | Passed |
| Ichinose Diamond Ski Area | ダイヤモンドゲレンデ | Passed |
| Ichinose Family Ski Area | Ichinose Family Front (lower) | Passed |
| Ichinose Yamanokami Ski Area | ダイヤモンドゲレンデ → モンキーコース → かもしかコース | Passed |
| Ischgl/Samnaun | 35 → 30 | Passed |
| Jack Frost | Thunderbolt | Passed |
| Jackson Hole Mountain Resort | Kemmerer (Upper) → Kemmerer (Lower) | Passed |
| Jigatake | ラビットコース → エコーゲレンデ | Passed |
| Jiminy Peak | Whitetail | Passed |
| Jisan Forest Resort | Unnamed mapped run | Passed |
| Kappl | Bergwiesenabfahrt → Mardinaabfahrt → Mardinaabfahrt, Almabfahrt | Passed |
| Kashimayari | コース5-A → コース5-C | Passed |
| Killington | Cascade - Headwall → Cascade → Cascade Runout | Passed |
| Kimberley Alpine Resort | Main | Passed |
| Kirchberg | Kaser | Passed |
| Kitzbühel | Pengelstein II | Passed |
| Kitzsteinhorn | 12 | Passed |
| Konjiam Resort | ThinQ 2 → ixi-O (씽큐 2 → 익시오) | Descent only |
| Kronplatz/Plan de Corones | 2a | Passed |
| Kumanoyu Ski Area | 第3Aコース → 第3初級コース | Passed |
| La Flégère | François Bonlieu → Retour Flégère | Passed |
| La Punt | Unnamed mapped run | Passed |
| La Thuile - Espace Saint Bernardo | San Bernardo → Primavera → Primavera, Belvedere Bassa → Belvedere Bassa | Passed |
| La Tzoumaz | Cœur supérieur → Unnamed mapped run | Passed |
| Lake Louise Ski Resort | Corridor → Paradise Bowl → Pika | Passed |
| Lake Songhua Resort | D1 → D7 | Passed |
| Laurel Mountain | Ski Top → Woodland Trail → Upper Wildcat → Lower Wildcat | Passed |
| Le Brévent | Blanchots → Combe Vioz | Passed |
| Le Massif de Charlevoix | La Bouchard → La Desjardins | Passed |
| Le Tour / Balme | Ecuries → Arve | Passed |
| Lech–Zürs | Steinmähder | Passed |
| Les Houches | Abbaye → Fontaines | Passed |
| Les Menuires | Unnamed mapped run → Montagnette → Menuires | Passed |
| Liberty Mountain | White Lightning | Passed |
| Little Switzerland | Big Deal | Passed |
| Lutsen Mountains | Caribou | Passed |
| Mad River Mountain | Mad River | Passed |
| Madarao Mountain Resort | Traverse → Giant → Carving | Passed |
| Madonna di Campiglio | Fis 3 TRE → Fis 3 TRE, Nambino | Passed |
| Maloja | Unnamed mapped run | Passed |
| Maruike Ski Area | 丸池Aコース, Maruike A Course | Passed |
| Mayrhofen | Ahorn AlbertAdler Tour → Ahorn Ebenwald → 4a | Passed |
| Megève Ski Area | Cabri → Petite Épaule → Chattrix | Passed |
| Méribel | Bartavelle | Passed |
| Mittersill | Resterhöhe | Passed |
| Mona Yongpyong | 실버, Silver | Passed |
| Mont-Sainte-Anne | L'Express → La Familliale | Passed |
| Monte Bondone | 3-Tre Panoramica → Lavaman → Cordela | Passed |
| Monterosa Ski | Del Monte → Dei Larici | Passed |
| Mount Hotham | Peach Bowl → The Canyon → Slalom Gully | Passed |
| Mount Norquay | Steelpipes → Black Magic → Unnamed mapped run → Mystic Trail | Passed |
| Mount Sunapee | Jet Stream | Passed |
| Mt Brighton | Thalackers | Passed |
| Mt Buller | Federation | Passed |
| Mt Hutt | Chair Bowl → Mid Towers 1 → Mid Towers 3 → International Express → International | Passed |
| Mt. Bachelor | Kangaroo | Passed |
| Mt.T | Unnamed mapped run | Passed |
| Muju Deogyusan Resort | 레이더스 하단 → 루키힐 | Passed |
| Myoko Suginohara Ski Resort | スーパーモーグル, Super Mogul Trail → Suginohara Trail → Park Connection | Passed |
| Nekoma Mountain | Black Valley 3 → Black Valley 4 | Passed |
| Nendaz | Alpage | Passed |
| Nishidateyama Ski Area | 西館山高天ヶ原側ゲレンデ, Nishitateyama Gelende | Passed |
| Nordic Mountain | Lightning | Passed |
| O2 Resort | 해피, Happy | Descent only |
| Oak Valley Snow Park | I | Passed |
| Okushiga Kogen Ski Area | 第3ゲレンデ, Course No. 3 | Passed |
| Olympic Valley | The Saddle → Dead Tree → Mountain Run | Passed |
| Ordino Arcalís | les Congestes → l'Hortell | Passed |
| Orelle | Mauriennaise | Passed |
| Paganella Ski | Campo Scuola Rolly Marchi | Passed |
| Pal Arinsal | Estadi Joan Carchat → Font Roja | Passed |
| Panorama | Little Dipper → Heaven Can Wait → Out Rider | Passed |
| Paoli Peaks | Graber's Express | Passed |
| Pejo 3000 | Saroden | Passed |
| Perisher | Excelerator | Passed |
| Phoenix Pyeongchang Snow Park | 듀크(중급), Duke → 도도(초급), Dodo | Passed |
| Pico Mountain | Upper Pike → Mid Pike | Passed |
| Pila | Couis 2 → Lo Goil | Passed |
| Pinzolo | Cioca 1 | Passed |
| Pontedilegno-Tonale | Contrabbandieri | Passed |
| Pontresina / Languard | Unnamed mapped run | Passed |
| RED Mountain | Upper Belle → Link's Line → Main Run → Centre Star | Passed |
| Revelstoke Mountain Resort | Denver Dollars → Chopper | Passed |
| Rio Pusteria – Bressanone | Gitsch | Passed |
| Roundtop Mountain | Upper Gunbarrel → Lower Gunbarrel | Passed |
| Saalbach | Hinterglemm-Runde, Westabfahrt → Westabfahrt | Passed |
| Saint-Martin-de-Belleville | Crêtes → Jérusalem → Liberty Ride La Riondaz → Pelozet → Planes | Passed |
| Samedan | Survih Ost | Passed |
| San Martino di Castrozza/Rolle Pass | Scandola → Rododendro | Passed |
| Schmittenhöhe | Nordabfahrt → 7 | Passed |
| See | Zeinisabfahrt, Zeiniswaldabfahrt → Panoramaabfahrt → Rossmooswaldabfahrt | Passed |
| Seven Springs | Gunnar Chair Line Slope → Giant Steps Slope → North Face Lifts | Passed |
| Shibutoge Ski Area | Unnamed mapped run → 渋峠ウェーバーコース, Shibutoge Weber Course | Passed |
| Sierra-at-Tahoe | Aspen | Passed |
| SilverStar Mountain | Whiskey Jack → Big Dipper | Passed |
| Silvretta Montafon | 2a → 3 → 1b | Passed |
| Ski Butternut | Lucifer's Leap → Hob Nob | Passed |
| Snow Creek | Holiday Bowl → Grenier's Gamble | Passed |
| Snowbasin | Dogleg → Sweet Revenge → Bullwinkle | Passed |
| Snowbird | Road To Provo → Old Ladies → Mark Malu Fork → Goblin Gully | Passed |
| Snowriver Mountain Resort | Superior | Passed |
| Snowy Range Ski Area | Sundance → Lower Drifter | Passed |
| Sölden | 14 | Passed |
| Spieljoch | 2 | Passed |
| St. Anton–St. Christoph | Grün → Hoppelweg, Grün → Hoppelweg → Platti Standard → Zammermoos - St. Anton | Passed |
| St. Moritz | Corviglia Run | Passed |
| Stoneham | La Bomba → La Grande-Virée | Passed |
| Stuben | Mittelstation - Rauz - Stuben → Rauztobel | Passed |
| Sun Peaks Resort | Front Door → Crystal Run → Highway 22 → Expo | Passed |
| Sun Valley | Gretchen's Gold → Hour Glass → Broadway | Passed |
| Sun Valley Ski Area | 白熊コース | Passed |
| Takamagahara Mammoth Ski Area | 高天ヶ原マンモスゲレンデ(上部) → 高天ヶ原マンモスゲレンデ(下部) | Passed |
| Tamarack Resort | La Bamba → Enigma | Passed |
| Tannenomori Okojo Ski Area | Unnamed mapped run | Passed |
| Taos Ski Valley | Porcupine → Al's Run | Passed |
| Telluride | Milk Run → Cimarron → Telluride Trail | Passed |
| Terakoya Ski Area | LIPSコース, LIPS Course | Passed |
| The Remarkables | Calypso | Passed |
| Thredbo | True Blue → Lower True Blue → Supertrail → Supertrail, Lower Village Trail | Passed |
| Thyon | Unnamed mapped run → Theytaz 2 → Snowpark → Trabanta → L'Etherolla → Les Masses | Passed |
| Tsugaike | Champion Slope | Passed |
| Val di Fassa/Carezza | Valvacin | Passed |
| Val di Fiemme/Obereggen | Campanil 1 → Val Todesca | Passed |
| Val Gardena/Alpe di Siusi | Fermeda 1 | Passed |
| Val Thorens | Linotte → Arolles → Hermine → Gentiane | Passed |
| Valle Nevado | Momia → Camino Bajo | Passed |
| Verbier | Mix → Etiértses, skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Route des Ruinettes → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Les Profs → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier, Combe → skitour: Arolla - Verbier, randonnée à ski: Arolla - Verbier | Passed |
| Veysonnaz | Bambino | Passed |
| Vivaldi Park Ski World | Techno | Passed |
| Welli Hilli Park | 슈퍼파이프 D2, Superpipe D2 | Descent only |
| Whitetail | Snow Dancer → Limelight | Passed |
| Wild Mountain | North Wild | Passed |
| Wilmot Mountain | Shenanigan | Passed |
| Yakebitaiyama Ski Area | ジャイアントスラロームコース | Passed |
| Yokoteyama Ski Area | 横手山第1ゲレンデ, Yokoteyama 1st Gelande | Passed |
| Yunding Snow Park | 22D 百里香, 22D Thymus → 22B 野蔷薇, 22B Field Rose → 22A 蓝刺头/迪桑特挑战之道, 22A Globe Thistle/Descente | Passed |
| Zermatt Matterhorn | Unnamed mapped run → Standard | Passed |
| Zillertal Arena | 40a → 38 | Passed |
| Zuoz | Muntatsch → Unnamed mapped run | Passed |

## Epic

| Country | State or province | Destination | Local status |
| --- | --- | --- | --- |
| Australia | — | Falls Creek | Mapped lap |
| Australia | — | Mount Hotham | Mapped lap |
| Australia | — | Perisher | Mapped lap |
| Austria | — | Saalbach & Zell am See-Kaprun | Choose area |
| Austria | — | Silvretta Montafon | Mapped lap |
| Austria | — | Ski Arlberg | Choose area |
| Austria | — | Sölden | Mapped lap |
| Austria | — | Zillertal | Choose area |
| Canada | Alberta | Nakiska | Playable |
| Canada | British Columbia | Fernie Alpine Resort | Playable |
| Canada | British Columbia | Kicking Horse | Playable |
| Canada | British Columbia | Kimberley Alpine Resort | Mapped lap |
| Canada | British Columbia | Whistler Blackcomb | Playable |
| Canada | Quebec | Mont-Sainte-Anne | Mapped lap |
| Canada | Quebec | Stoneham | Mapped lap |
| France | — | Les 3 Vallées | Choose area |
| Italy | — | Skirama Dolomiti | Choose area |
| Japan | — | Hakuba Valley | Choose area |
| Japan | — | Rusutsu Resort | Playable |
| Switzerland | — | Andermatt-Sedrun-Disentis | Choose area |
| Switzerland | — | Crans-Montana | Mapped lap |
| Switzerland | — | Verbier 4 Vallées | Choose area |
| United States | California | Kirkwood | Playable |
| United States | California | Northstar | Playable |
| United States | California / Nevada | Heavenly | Playable |
| United States | Colorado | Beaver Creek | Playable |
| United States | Colorado | Breckenridge | Playable |
| United States | Colorado | Crested Butte | Playable |
| United States | Colorado | Keystone | Playable |
| United States | Colorado | Telluride | Mapped lap |
| United States | Colorado | Vail | Playable |
| United States | Indiana | Paoli Peaks | Mapped lap |
| United States | Michigan | Mt Brighton | Mapped lap |
| United States | Minnesota | Afton Alps | Playable |
| United States | Missouri | Hidden Valley | Mapped lap |
| United States | Missouri | Snow Creek | Mapped lap |
| United States | New Hampshire | Attitash | Mapped lap |
| United States | New Hampshire | Crotched | Mapped lap |
| United States | New Hampshire | Mount Sunapee | Mapped lap |
| United States | New Hampshire | Wildcat | Playable |
| United States | New York | Hunter Mountain | Mapped lap |
| United States | Ohio | Alpine Valley | Mapped lap |
| United States | Ohio | Boston Mills | Mapped lap |
| United States | Ohio | Brandywine | Mapped lap |
| United States | Ohio | Mad River Mountain | Mapped lap |
| United States | Pennsylvania | Big Boulder | Mapped lap |
| United States | Pennsylvania | Hidden Valley | Mapped lap |
| United States | Pennsylvania | Jack Frost | Mapped lap |
| United States | Pennsylvania | Laurel Mountain | Mapped lap |
| United States | Pennsylvania | Liberty Mountain | Mapped lap |
| United States | Pennsylvania | Roundtop Mountain | Mapped lap |
| United States | Pennsylvania | Seven Springs | Mapped lap |
| United States | Pennsylvania | Whitetail | Mapped lap |
| United States | Utah | Park City | Playable |
| United States | Vermont | Mount Snow | Playable |
| United States | Vermont | Okemo | Playable |
| United States | Vermont | Stowe | Playable |
| United States | Washington | Stevens Pass | Playable |
| United States | Wisconsin | Wilmot Mountain | Mapped lap |

## Ikon

| Country | State or province | Destination | Local status |
| --- | --- | --- | --- |
| Andorra | — | Grandvalira Resorts Andorra | Choose area |
| Australia | — | Mt Buller | Mapped lap |
| Australia | — | Thredbo | Mapped lap |
| Austria | — | Ischgl | Choose area |
| Austria | — | Kitzbühel | Choose area |
| Canada | Alberta | SkiBig3 | Choose area |
| Canada | British Columbia | Cypress Mountain | Playable |
| Canada | British Columbia | Panorama | Mapped lap |
| Canada | British Columbia | RED Mountain | Mapped lap |
| Canada | British Columbia | Revelstoke Mountain Resort | Mapped lap |
| Canada | British Columbia | SilverStar Mountain | Mapped lap |
| Canada | British Columbia | Sun Peaks Resort | Mapped lap |
| Canada | Ontario | Blue Mountain | Playable |
| Canada | Quebec | Le Massif de Charlevoix | Mapped lap |
| Canada | Quebec | Tremblant | Playable |
| Chile | — | Valle Nevado | Mapped lap |
| China | — | Beidahu Ski Resort | Mapped lap |
| China | — | Lake Songhua Resort | Mapped lap |
| China | — | Yunding Snow Park | Mapped lap |
| France | — | Chamonix Mont-Blanc Valley | Choose area |
| France | — | Megève Ski Area | Mapped lap |
| Italy | — | Dolomiti Superski | Choose area |
| Italy | — | Valle d’Aosta | Choose area |
| Japan | — | APPI Resort | Mapped lap |
| Japan | — | Arai Mountain Resort | Mapped lap |
| Japan | — | Furano Ski Resort | Playable |
| Japan | — | Madarao Mountain Resort | Mapped lap |
| Japan | — | Mt.T | Mapped lap |
| Japan | — | Myoko Suginohara Ski Resort | Mapped lap |
| Japan | — | Nekoma Mountain | Mapped lap |
| Japan | — | Niseko United | Playable |
| Japan | — | Shiga Kogen Mountain Resort | Choose area |
| Japan | — | Zao Onsen Ski Resort | Playable |
| New Zealand | — | Coronet Peak, The Remarkables, Mt Hutt | Choose area |
| South Korea | — | Mona Yongpyong | Mapped lap |
| Switzerland | — | St. Moritz | Choose area |
| Switzerland | — | Zermatt Matterhorn | Mapped lap |
| United States | Alaska | Alyeska Resort | Mapped lap |
| United States | California | Big Bear Mountain Resort | Choose area |
| United States | California | June Mountain | Playable |
| United States | California | Mammoth Mountain | Playable |
| United States | California | Palisades Tahoe | Playable |
| United States | California | Sierra-at-Tahoe | Mapped lap |
| United States | California | Snow Valley | Playable |
| United States | Colorado | Arapahoe Basin | Playable |
| United States | Colorado | Aspen Snowmass | Choose area |
| United States | Colorado | Copper Mountain | Playable |
| United States | Colorado | Eldora Mountain Resort | Mapped lap |
| United States | Colorado | Steamboat | Playable |
| United States | Colorado | Winter Park Resort | Playable |
| United States | Idaho | Schweitzer | Playable |
| United States | Idaho | Sun Valley | Choose area |
| United States | Maine | Sugarloaf | Playable |
| United States | Maine | Sunday River | Playable |
| United States | Michigan | Boyne Mountain | Playable |
| United States | Michigan | Snowriver Mountain Resort | Mapped lap |
| United States | Michigan | The Highlands | Playable |
| United States | Minnesota | Lutsen Mountains | Mapped lap |
| United States | Montana | Big Sky Resort | Playable |
| United States | New Hampshire | Loon Mountain | Playable |
| United States | New Mexico | Taos Ski Valley | Mapped lap |
| United States | Oregon | Mt. Bachelor | Mapped lap |
| United States | Pennsylvania | Blue Mountain Resort | Mapped lap |
| United States | Pennsylvania | Camelback Resort | Mapped lap |
| United States | Utah | Alta Ski Area | Mapped lap |
| United States | Utah | Brighton | Playable |
| United States | Utah | Deer Valley Resort | Mapped lap |
| United States | Utah | Snowbasin | Mapped lap |
| United States | Utah | Snowbird | Mapped lap |
| United States | Utah | Solitude Mountain Resort | Playable |
| United States | Vermont | Killington - Pico | Choose area |
| United States | Vermont | Stratton | Playable |
| United States | Vermont | Sugarbush Resort | Playable |
| United States | Washington | Crystal Mountain Resort | Playable |
| United States | Washington | The Summit at Snoqualmie | Playable |
| United States | West Virginia | Snowshoe Mountain | Playable |
| United States | Wisconsin | Granite Peak Resort | Mapped lap |
| United States | Wyoming | Jackson Hole Mountain Resort | Mapped lap |

## Ikon Bonus Mountains

| Country | State or province | Destination | Local status |
| --- | --- | --- | --- |
| Canada | British Columbia | Grouse Mountain | Mapped lap |
| United States | Idaho | Tamarack Resort | Mapped lap |
| United States | Massachusetts | Jiminy Peak | Mapped lap |
| United States | Massachusetts | Ski Butternut | Mapped lap |
| United States | Michigan | Caberfae Peaks | Mapped lap |
| United States | Minnesota | Buck Hill | Mapped lap |
| United States | Minnesota | Giants Ridge Recreation Area | Mapped lap |
| United States | Minnesota | Wild Mountain | Mapped lap |
| United States | New Hampshire | Cranmore Mountain Resort | Mapped lap |
| United States | Wisconsin | Crystal Ridge | Mapped lap |
| United States | Wisconsin | Devil’s Head Resort | Mapped lap |
| United States | Wisconsin | Little Switzerland | Mapped lap |
| United States | Wisconsin | Nordic Mountain | Mapped lap |
| United States | Wyoming | Snowy Range Ski Area | Mapped lap |

## Ski areas within a destination

Each status below applies to an individual directory entry. Combined destinations open a choice of member areas. Areas listed here are excluded from the totals above. [Epic partners](https://www.epicpass.com/regions/partner-resorts.aspx) · [Ikon shared areas](https://www.ikonpass.com/en/compare-passes) · [Chamonix](https://www.ikonpass.com/en/destinations/chamonix-mont-blanc-valley) · [St. Moritz](https://www.ikonpass.com/en/faq) · [Andorra](https://www.grandvalira.com/en/ski-pass/ikon-pass)

| Pass | Destination | Area entry status | Ski areas |
| --- | --- | --- | --- |
| Epic | Andermatt-Sedrun-Disentis | Mapped lap | Andermatt-Sedrun, Disentis |
| Epic | Hakuba Valley | Mapped lap | Hakuba 47, Hakuba Cortina, Hakuba Goryu, Hakuba Happo One, Hakuba Iwatake, Hakuba Norikura, Hakuba Sanosaka, Jigatake, Kashimayari, Tsugaike |
| Epic | Les 3 Vallées | Mapped lap | Courchevel, Les Menuires, Méribel, Orelle, Saint-Martin-de-Belleville, Val Thorens |
| Epic | Les 3 Vallées | Choose area | Brides-les-Bains |
| Epic | Saalbach & Zell am See-Kaprun | Mapped lap | Kitzsteinhorn, Saalbach, Schmittenhöhe |
| Epic | Ski Arlberg | Mapped lap | Lech–Zürs, St. Anton–St. Christoph, Stuben |
| Epic | Skirama Dolomiti | Mapped lap | Alpe Cimbra, Folgarida-Marilleva, Madonna di Campiglio, Monte Bondone, Paganella Ski, Pejo 3000, Pinzolo, Pontedilegno-Tonale |
| Epic | Verbier 4 Vallées | Mapped lap | Bruson, La Tzoumaz, Nendaz, Thyon, Verbier, Veysonnaz |
| Epic | Zillertal | Mapped lap | Hintertux, Hochfügen-Hochzillertal, Mayrhofen, Spieljoch, Zillertal Arena |
| Ikon | Aspen Snowmass | Playable | Aspen Highlands, Aspen Mountain, Buttermilk, Snowmass |
| Ikon | Big Bear Mountain Resort | Playable | Bear Mountain, Snow Summit |
| Ikon | Chamonix Mont-Blanc Valley | Mapped lap | Grands Montets, La Flégère, Le Brévent, Le Tour / Balme, Les Houches |
| Ikon | Coronet Peak, The Remarkables, Mt Hutt | Mapped lap | Coronet Peak, Mt Hutt, The Remarkables |
| Ikon | Dolomiti Superski | Mapped lap | 3 Peaks Dolomites, Alpe Lusia – San Pellegrino, Alta Badia, Arabba/Marmolada, Civetta, Cortina d’Ampezzo, Kronplatz/Plan de Corones, Rio Pusteria – Bressanone, San Martino di Castrozza/Rolle Pass, Val di Fassa/Carezza, Val di Fiemme/Obereggen, Val Gardena/Alpe di Siusi |
| Ikon | Grandvalira Resorts Andorra | Mapped lap | Grandvalira, Ordino Arcalís, Pal Arinsal |
| Ikon | Ischgl | Mapped lap | Galtür, Ischgl/Samnaun, Kappl, See |
| Ikon | Killington - Pico | Mapped lap | Killington, Pico Mountain |
| Ikon | Kitzbühel | Mapped lap | Kirchberg, Mittersill |
| Ikon | Niseko United | Linked ski area | Annupuri, Grand Hirafu, Hanazono, Niseko Village |
| Ikon | Palisades Tahoe | Mapped lap | Alpine Meadows, Olympic Valley |
| Ikon | Shiga Kogen Mountain Resort | Mapped lap | Giant Ski Area, Hasuike Ski Area, Hoppo Bunadaira Ski Area, Ichinose Diamond Ski Area, Ichinose Family Ski Area, Ichinose Yamanokami Ski Area, Kumanoyu Ski Area, Maruike Ski Area, Nishidateyama Ski Area, Okushiga Kogen Ski Area, Shibutoge Ski Area, Sun Valley Ski Area, Takamagahara Mammoth Ski Area, Tannenomori Okojo Ski Area, Terakoya Ski Area, Yakebitaiyama Ski Area, Yokoteyama Ski Area |
| Ikon | Shiga Kogen Mountain Resort | Mapped descent | Higashidateyama Ski Area |
| Ikon | SkiBig3 | Mapped lap | Banff Sunshine, Lake Louise Ski Resort, Mount Norquay |
| Ikon | St. Moritz | Mapped lap | Corvatsch / Furtschellas, Corviglia / Piz Nair, Diavolezza / Lagalb, La Punt, Maloja, Pontresina / Languard, Samedan, Zuoz |
| Ikon | St. Moritz | Terrain guide | S-chanf |
| Ikon | Sun Valley | Mapped lap | Dollar Mountain |
| Ikon | The Summit at Snoqualmie | Playable | Alpental |
| Ikon | Valle d’Aosta | Mapped lap | Cervino Ski Paradise, Courmayeur Mont Blanc, La Thuile - Espace Saint Bernardo, Monterosa Ski, Pila |
