import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";
import type { Panels } from "./vehicle-body";
import { Finish } from "./vehicle-finish";

type Point = [number, number, number];
type Surface = (x: number, height: number, offset?: number) => Point;
type Style = "rally" | "golf" | "classic" | "mpv" | "electric";
const black = 0x0b121a, charcoal = 0x202830, metal = 0x70818d, bright = 0xc3cdd1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function compactStyle(model: VehicleModel): Style | undefined {
  if (model === VEHICLES.yaris) return "rally";
  if (model === VEHICLES.golf) return "golf";
  if (model === VEHICLES.felicia) return "classic";
  if (model === VEHICLES.scenic) return "mpv";
  if (model === VEHICLES.roadster) return "electric";
}

// Each rail joins the sill to the shorter roof. The interval beginning on
// this rail owns the specified finish. Lift and drop shape the glass only.
type Rail = [bottom: number, roof: number, panel: "paint" | "black" | "rear" | "front",
  lift: number, drop: number];

export function compactRails(style: Style, b: number, top: number): Rail[] {
  // Split the front quarter light where the high seating position and the
  // long base of the windscreen meet. The second post sits over the door cut.
  if (style === "mpv") return [
    [0,0,"paint",0,0], [.082,.051,"rear",.083,.095], [.113,.092,"rear",.035,.035],
    [.164,.148,"rear",.014,.016], [.335,.382,"rear",.004,.012], [.411,.5,"rear",0,.01],
    [b-.021,top-.036,"black",0,.01], [b+.024,top+.035,"front",0,.01],
    [.667,.794,"front",.001,.018], [.796,.882,"black",.016,.03],
    [.812,.905,"front",.023,.038], [.951,.958,"paint",.119,.21], [1,1,"paint",0,0],
  ];
  // A low, uninterrupted canopy. The dark sail is broad at the haunches
  // and the amber side pane tapers as it joins the front deck.
  if (style === "electric") return [
    [0,0,"paint",0,0], [.094,.041,"black",.295,.249],
    [.134,.063,"front",.306,.281], [.199,.104,"front",.18,.144],
    [.284,.181,"front",.084,.055], [.399,.297,"front",.038,.023],
    [.539,.5,"front",.018,.016], [.648,.697,"front",.009,.019],
    [.788,.85,"front",.008,.032], [.876,.928,"front",.023,.106],
    [.944,.971,"black",.099,.309], [1,1,"black",0,0],
  ];
  if (style === "rally") return [
    [0,0,"paint",0,0], [.111,.066,"paint",.16,.19],
    [.189,.122,"rear",.264,.224], [.212,.159,"rear",.20,.103],
    [.284,.252,"rear",.104,.031], [b-.032,top-.063,"black",.034,.014], [b,.5,"black",.022,.014],
    [b+.024,top+.035,"front",.01,.014], [.56,.624,"front",.006,.013],
    [.7,.783,"front",.004,.012], [.84,.903,"front",.002,.016],
    [.923,.946,"front",.002,.044], [.97,.967,"black",.024,.138], [1,1,"black",0,0],
  ];
  if (style === "golf") return [
    [0,0,"paint",0,0], [.063,.055,"paint",.035,.051],
    [.132,.176,"rear",.107,.12], [.161,.205,"rear",.059,.037],
    [.281,.319,"rear",.032,.017], [.406,.464,"rear",.018,.011], [.443,.5,"rear",.016,.011],
    [b-.023,top-.058,"black",.009,.013], [b+.021,top+.014,"front",.009,.013],
    [.72,.786,"front",.003,.009], [.859,.896,"front",0,.019],
    [.925,.933,"front",0,.042], [.964,.957,"paint",.022,.123], [1,1,"paint",0,0],
  ];
  return [
    [0,0,"paint",0,0], [.076,.092,"rear",.043,.061], [.104,.122,"rear",.014,.016],
    [.246,.174,"black",.003,.01], [.259,.196,"rear",.003,.01],
    [.403,.5,"rear",.002,.007], [b-.022,top-.039,"paint",.002,.006],
    [b+.025,top+.026,"front",.002,.006], [.729,.808,"front",.004,.006],
    [.9,.928,"front",.006,.011], [.96,.958,"paint",.035,.085], [1,1,"paint",0,0],
  ];
}

/** Reuse the identical rail on both sides of each material boundary.
 * The cap and sill have their own chords, including at the swept C-post. */
export function compactWindows(p: Panels, rails: Rail[], s: number, style: Style, paint: number,
  shoulder: (sign: number, t: number) => Point, top: (sign: number, t: number) => Point) {
  const normal: Point = [s,0,0];
  const classic = style === "classic";
  const rows = rails.map(([u,t,,lift,drop]) => {
    const a=shoulder(s,u), b=top(s,t);
    const base=lift+(classic?.044:.039), crown=1-drop-(classic?.064:.069);
    return [0,base-.024,base,mix(base,crown,.34),mix(base,crown,.75),crown,crown+.024,1].map((h):Point => [
      mix(a[0],b[0],h) + s*(classic?.015:.033)*Math.sin(Math.PI*h)*Math.sin(Math.PI*t),
      mix(a[1],b[1],h),mix(a[2],b[2],h),
    ]);
  });
  const glass = style === "electric" ? [0x412d22,0x865235,0xd19355,0xedc892]
    : style === "rally" ? [0x142232,0x263b51,0x496580,0x7f9bb2]
    : classic ? [0x2d393f,0x374b51,0x597881,0x93aeb3] : [0x1e2b37,0x2c3d50,0x48677f,0x8199aa];
  const rear = classic ? glass : style === "rally" ? [0x0a1018,0x111f2a,0x223342,0x405266]
    : [0x111b25,0x1d2c3a,0x384a5c,0x566e84];
  let first = 0, last = 0;
  for (let i=0; i+1<rails.length; i++) {
    const kind = rails[i][2], a=rows[i], b=rows[i+1];
    if (i===last) {
      first=i;
      do { last++; } while (last+1<rails.length && rails[last][2]===kind);
    }
    const texture = (at:number) => (rails[at][0]-rails[first][0])/(rails[last][0]-rails[first][0]);
    const u=texture(i), U=texture(i+1);
    for (let j=0; j<7; j++) {
      const shape=[a[j],b[j],b[j+1],a[j+1]];
      if (style==="electric" && kind!=="paint" && (j===0 || j===6))
        p.face(shape,black,normal,j===0?0x293340:0x1e2936,Finish.Trim);
      else if (kind==="paint" || j===0 || j===6)
        p.face(shape,paint,normal,paint,Finish.Enamel);
      else if (kind==="black") p.face(shape,black,normal,j>=5?0x252e37:0x13181f,Finish.Trim);
      else if (j===1 || j===5)
        p.face(shape,black,normal,j===1&&!classic&&style==="golf"?metal:0x242c35,Finish.Rubber);
      else {
        const colors=kind==="front"?glass:rear, v=[0,.34,.75,1];
        p.face(shape,colors[j-2],normal,colors[j-1],Finish.Glass,
          [[u,v[j-2]],[U,v[j-2]],[U,v[j-1]],[u,v[j-1]]]);
      }
    }
  }
}

/** Loft the lip into the crown and taper its tips towards the rear lights.
 * Keep the original central high brake strip attachment. */
export function compactWing(p: Panels, edge: Point, style: "rally" | "golf", paint: number) {
  const rally=style==="rally", length=rally?.2115:.1745;
  const finish=rally?Finish.Trim:Finish.Enamel;
  const end=edge[0]+(rally?.052:.02);
  const sections=[0,.34,.69,.88,1];
  for(const s of [-1,1]) {
    const row=(t:number): Point[]=>{
      const x=s*end*t;
      const z=edge[2]-length+(rally?.065:.038)*t**4;
      const y=edge[1]+(rally?.051:.038)-(rally?.045:.031)*t**4;
      return [[x,y-.006,edge[2]+.051],[x,y,z],[x,y-(rally?.045:.033),z+.003],
        [x,y-(rally?.061:.049),edge[2]+.004]];
    };
    let a=row(0);
    for (const t of sections.slice(1)) {
      const b=row(t);
      p.face([a[0],b[0],b[1],a[1]],rally?0x303640:paint,[0,1,0],rally?0x171f29:paint,finish);
      p.face([a[1],b[1],b[2],a[2]],rally?charcoal:paint,[0,0,-1],charcoal,finish);
      p.face([a[2],b[2],b[3],a[3]],black,[0,-1,0],charcoal,Finish.Trim);
      p.face([a[3],b[3],b[0],a[0]],rally?charcoal:paint,[0,0,1],rally?black:paint,finish);
      a=b;
    }
    p.face(a,rally?black:paint,[s,0,0],rally?charcoal:paint,finish);
  }
}

export function compactSill(p:Panels, m:VehicleModel, style:Style, s:number, length:number, paint:number) {
  const width=m.width/2, bottom=m.clearance, normal:Point=[s,0,0];
  if (style==="mpv") {
    // Broad body-coloured rubbing strip. Vary thickness at the turned ends.
    const rib=(u:number):Point[]=>{
      const z=length*.5*u,x=width*(.95+.013*u**4),y=bottom+.238-.021*u;
      return [[s*(x-.061),y-.058,z],[s*x,y-.042,z],[s*x,y+.032,z],[s*(x-.052),y+.061,z]];
    };
    let a=rib(-1);
    for (const t of [-.78,0,.78,1]){
      const b=rib(t);
      p.face([a[0],b[0],b[1],a[1]],black,normal,charcoal,Finish.Trim);
      p.face([a[1],b[1],b[2],a[2]],0x434d5b,normal,paint,Finish.Enamel);
      p.face([a[2],b[2],b[3],a[3]],metal,normal,paint,Finish.Enamel);
      a=b;
    }
    p.face(rib(-1),charcoal,[0,0,-1]);
    p.face(a,charcoal,[0,0,1]);
    p.box(s*(width-.091),bottom+.035,0,.104,.07,length,paint);
    return;
  }
  if (style==="electric") {
    // Sweep the undertray up ahead of the haunch. The inboard edge stays
    // outside all four downward-facing ports, even at the rear kick-up.
    const rib=(u:number):Point[]=>{
      const z=length*.5*u, rise=Math.max(0,-u)**3;
      const x=width-.042-.018*(1-u*u), y=bottom+.019+rise*.056;
      return [[s*(width-.171),bottom,z],[s*x,y,z],[s*(x+.021),y+.034,z],
        [s*(x-.007),y+.1+.24*rise,z],[s*(x-.172),y+.144+.21*rise,z]];
    };
    let a=rib(-1);
    p.face(a,black,[0,0,-1]);
    for (const u of [-.92,-.77,-.44,-.15,.28,.67,1]) {
      const b=rib(u);
      p.face([a[0],b[0],b[1],a[1]],black,[0,-1,0],charcoal,Finish.Trim);
      p.face([a[1],b[1],b[2],a[2]],black,normal,0x343e4a,Finish.Trim);
      p.face([a[2],b[2],b[3],a[3]],0x939eaa,normal,paint,Finish.Enamel);
      p.face([a[3],b[3],b[4],a[4]],paint,[s,1,0],paint,Finish.Enamel);
      a=b;
    }
    p.face(a,black,[0,0,1]);
    return;
  }
  if (style==="classic") {
    // Narrow guard along the two door panels, with a folded top and bottom.
    const level=bottom+.225;
    const at=(u:number):Point[]=>{
      const x=width*(.96+.013*u**4),z=length*.5*u;
      return [[s*(x-.035),level-.037,z],[s*x,level-.029,z],[s*x,level+.021,z],[s*(x-.038),level+.034,z]];
    };
    const left=at(-1), middle=at(0), right=at(1);
    for (const [a,b] of [[left,middle],[middle,right]])for(let i=0;i<3;i++)
      p.face([a[i],b[i],b[i+1],a[i+1]],i===0?black:charcoal,normal,i===2?0x515861:charcoal,Finish.Rubber);
    p.face(left,black,[0,0,-1]); p.face(right,black,[0,0,1]);
    p.box(s*(width-.091),bottom+.035,0,.104,.07,length,charcoal);
    return;
  }
  const rally=style==="rally";
  const at=(t:number):Point[]=>{
    const z=length*.5*t, x=width-(rally?.013:.046);
    const lift=t**4*(rally&&t<0?.075:.013);
    return [[s*(x-.156),bottom,z],[s*x,bottom+.009,z],[s*x,bottom+.042+lift,z],
      [s*(x-.036),bottom+(rally?.087:.081)+lift,z],[s*(x-.16),bottom+.105+lift,z]];
  };
  let a=at(-1);
  p.face(a,charcoal,[0,0,-1]);
  for(const t of [-.78,0,.78,1]){
    const b=at(t);
    for(let i=0;i<4;i++) {
      const edge=i===2;
      const color=edge?paint:i===3&&!rally?paint:black;
      p.face([a[i],b[i],b[i+1],a[i+1]],color,normal,i===1?charcoal:color,
        edge||i===3&&!rally?Finish.Enamel:Finish.Trim);
    }
    a=b;
  }
  p.face(a,charcoal,[0,0,1]);
}

// A rib is defined in fractions of half-width and of the active bumper
// height. All apertures and fins sit on the same curved skin as the optics.
type Rib = [x:number, low:number, high:number];
export function compactFascia(p: Panels, style: Style, front: boolean, point: Surface, paint: number) {
  const out:Point = [0,0,front?1:-1];
  for (const s of [-1,1]) {
    function band(color:number, upper:number, surface:Finish, base:number, lip:number, ribs:Rib[]) {
      let a:Point|undefined, b:Point|undefined;
      for (const [x,v,w] of ribs) {
        const c=point(s*x,v,base), d=point(s*x,w,lip);
        if (a&&b) p.face([a,c,d,b],color,out,upper,surface);
        a=c; b=d;
      }
    }
    const slot=(rows:Rib[])=>band(black,0x161e26,Finish.Trim,.014,.013,rows);
    const ledge=(rows:Rib[])=>band(0x15202c,0x53616e,Finish.Trim,.021,.029,rows);
    if (style==="electric" && front) {
      // Recesses leave the jet mouths clear. At the inner shoulder the
      // blades meet in a shallow V below the blank nose of the 2017 concept.
      slot([[0,.087,.402],[.242,.086,.36],[.392,.127,.338],[.612,.133,.295],[.804,.129,.312]]);
      slot([[.677,.261,.387],[.725,.227,.486],[.791,.235,.619],[.852,.274,.648],[.882,.303,.526]]);
      band(black,0x2d3948,Finish.Trim,.06,.03,
        [[0,.007,.104],[.254,.012,.124],[.456,.029,.177],[.672,.018,.156],[.832,.128,.189],[.892,.228,.329]]);
      band(0x5b6876,paint,Finish.Enamel,.03,.021,
        [[0,.401,.467],[.203,.36,.438],[.336,.331,.428],[.413,.31,.422]]);
      for (const h of [.188,.256])
        ledge([[.268,h,h+.025],[.355,h-.01,h+.012],[.52,h-.024,h-.001],[.694,h-.008,h+.012]]);
      ledge([[.695,.262,.312],[.759,.339,.421],[.837,.525,.55]]);
      band(charcoal,0x495160,Finish.Trim,.014,.017,[[.048,.765,.8],[.226,.787,.81],[.419,.834,.86]]);
    } else if (style==="electric") {
      slot([[0,.042,.376],[.225,.046,.362],[.339,.081,.345],[.47,.112,.317],[.786,.099,.302],[.862,.188,.339]]);
      band(0x0c131d,0x344452,Finish.Trim,.057,.027,
        [[0,.009,.071],[.308,.017,.089],[.485,.054,.14],[.707,.038,.12],[.838,.104,.219]]);
      for (const x of [.209,.34,.756])
        band(black,0x43525f,Finish.Trim,.072,.024,[[x,.041,.294],[x+.032,.076,.294]]);
      band(black,0x2c3545,Finish.Trim,.017,.019,
        [[0,.657,.739],[.235,.658,.75],[.397,.69,.79],[.666,.759,.845]]);
      band(0x3e4c59,paint,Finish.Enamel,.02,.014,[[.69,.325,.388],[.762,.337,.44],[.862,.417,.541]]);
    } else if (style==="mpv" && front) {
      // Split intakes descend towards the centre of the short bonnet.
      slot([[.073,.678,.75],[.157,.634,.824],[.329,.663,.882],[.549,.72,.926]]);
      for(const h of [.693,.746,.797]){
        const x=h>.78?.2:.129;
        ledge([[x,h,h+.013],[.305,h+.029,h+.046],[.498,h+.062,h+.077]]);
      }
      band(metal,bright,Finish.Alloy,.019,.023,[[.074,.744,.77],[.183,.812,.838],[.519,.908,.934]]);
      slot([[0,.129,.408],[.277,.134,.401],[.448,.157,.394],[.594,.186,.381],[.842,.238,.37]]);
      for (const h of [.184,.246,.308])
        ledge([[0,h,h+.018],[.286,h,h+.017],[.579,h+.037,h+.052]]);
      band(charcoal,paint,Finish.Enamel,.054,.024,
        [[0,.034,.132],[.322,.041,.136],[.539,.065,.185],[.737,.084,.219],[.861,.147,.246]]);
      band(0x4c5567,paint,Finish.Enamel,.036,.025,[[.341,.434,.529],[.591,.465,.556],[.847,.487,.579]]);
    } else if (style==="mpv") {
      band(black,0x404550,Finish.Rubber,.029,.017,
        [[0,.051,.23],[.376,.051,.225],[.598,.069,.244],[.812,.093,.239]]);
      band(0x414955,paint,Finish.Enamel,.033,.025,
        [[0,.258,.361],[.395,.263,.367],[.606,.275,.384],[.867,.319,.375]]);
      band(0x424e5b,paint,Finish.Enamel,.014,.01,
        [[0,.416,.701],[.293,.415,.68],[.444,.448,.617]]);
      ledge([[0,.692,.724],[.245,.691,.725],[.343,.682,.709]]);
      band(0x890c1b,0xed3931,Finish.Lens,.026,.028,
        [[.424,.187,.219],[.512,.182,.238],[.607,.194,.236]]);
    } else if (front && style==="rally") {
      slot([[0,.094,.711],[.274,.094,.699],[.487,.105,.686],[.598,.13,.674],[.695,.176,.47]]);
      band(0x293340,black,Finish.Trim,.031,.023,
        [[0,.689,.72],[.28,.678,.711],[.488,.67,.691],[.605,.638,.685],[.704,.431,.508]]);
      // The rectangular intercooler is visible through a staggered grille.
      for(let j=0;j<7;j++){
        const v=.148+j*.073;
        ledge([[0,v,v+.016],[.259,v,v+.016],[.46,v,v+.016],[j<5?.617:.57,v+.005,v+.019]]);
      }
      for(let i=1;i<=8;i++) {
        const x=i*.068;
        band(0x2c3540,0x1f282e,Finish.Trim,.024,.024,[[x,.16,.643],[x+.009,.16,.643]]);
      }
      slot([[.678,.35,.486],[.728,.156,.615],[.809,.148,.638],[.884,.194,.601]]);
      ledge([[.692,.499,.553],[.75,.576,.633],[.828,.602,.668],[.884,.568,.613]]);
      band(black,0x353b46,Finish.Trim,.067,.039,
        [[0,.006,.118],[.342,.008,.116],[.615,.025,.167],[.768,.043,.144],[.87,.127,.208]]);
    } else if (front && style==="golf") {
      slot([[0,.667,.919],[.22,.669,.922],[.389,.693,.921],[.547,.726,.909]]);
      for(const h of [.72,.82,.91])
        band(h===.72?metal:black,h===.72?bright:0x525e6a,Finish.Alloy,.024,.019,
          [[0,h,h+.018],[.269,h,h+.019],[.494,h+(h===.72?.029:0),h+(h===.72?.047:.018)]]);
      slot([[0,.159,.39],[.292,.168,.387],[.525,.19,.38],[.649,.216,.362],[.873,.204,.378]]);
      for (let i=0;i<3;i++){
        const h=.186+i*.07;
        ledge([[0,h,h+.018],[.302,h+.006,h+.024],[.543,h+.026,h+.041]]);
      }
      band(charcoal,paint,Finish.Enamel,.055,.024,
        [[0,.038,.157],[.31,.048,.161],[.513,.051,.183],[.68,.092,.218],[.858,.113,.17]]);
      band(metal,bright,Finish.Alloy,.025,.034,[[.558,.209,.231],[.716,.212,.235],[.858,.263,.289]]);
      slot([[.61,.224,.36],[.682,.231,.4],[.851,.274,.429]]);
    } else if (front) {
      // Early, horizontal Felicia grille and the full-width black rubbing rail.
      slot([[0,.699,.92],[.245,.694,.926],[.479,.706,.909],[.564,.748,.901]]);
      for (const v of [.739,.82,.887])
        ledge([[0,v,v+.028],[.26,v,v+.028],[.546,v-.005,v+.017]]);
      band(charcoal,paint,Finish.Enamel,.017,.024,
        [[0,.911,.982],[.248,.913,.982],[.445,.904,.982],[.551,.898,.958]]);
      band(black,0x41494f,Finish.Rubber,.039,.025,
        [[0,.334,.416],[.31,.333,.418],[.54,.34,.426],[.76,.344,.439],[.902,.358,.453]]);
      slot([[0,.116,.294],[.249,.121,.296],[.391,.126,.284],[.475,.146,.248]]);
      for(const h of [.16,.213,.268]) ledge([[0,h,h+.016],[.224,h,h+.016],[.389,h,h+.016]]);
      band(black,metal,Finish.Trim,.035,.026,[[.55,.144,.291],[.688,.144,.291],[.807,.152,.278]]);
      band(0x615e47,0xe3dbc4,Finish.Lens,.042,.037,[[.58,.176,.256],[.776,.177,.255]]);
    } else if (style==="rally") {
      slot([[0,.023,.264],[.274,.024,.248],[.483,.039,.278],[.715,.041,.27],[.857,.153,.207]]);
      for(const x of [.122,.294,.443])
        band(0x11171e,0x45535e,Finish.Trim,.069,.032,[[x,.012,.232],[x+.032,.031,.227]]);
      ledge([[.315,.264,.296],[.51,.267,.301],[.683,.258,.294],[.824,.218,.271]]);
      band(black,0x293542,Finish.Trim,.019,.023,[[0,.69,.905],[.237,.697,.909],[.445,.73,.925],[.523,.78,.901]]);
    } else if (style==="golf") {
      slot([[0,.031,.187],[.301,.032,.196],[.566,.03,.203],[.834,.077,.179]]);
      band(metal,bright,Finish.Alloy,.033,.024,[[0,.173,.19],[.32,.181,.2],[.587,.19,.211],[.819,.174,.196]]);
      band(0x53616b,paint,Finish.Enamel,.015,.013,[[0,.411,.671],[.285,.412,.67],[.399,.448,.62]]);
      band(0x3e4d59,paint,Finish.Enamel,.023,.01,[[0,.661,.698],[.29,.659,.698],[.43,.611,.676]]);
    } else {
      band(black,0x41494e,Finish.Rubber,.034,.027,[[0,.249,.356],[.323,.248,.356],[.611,.256,.362],[.907,.292,.386]]);
      band(black,0x353d43,Finish.Trim,.025,.022,[[0,.649,.737],[.238,.647,.737],[.327,.666,.722]]);
      band(0x20262d,metal,Finish.Trim,.023,.014,[[0,.097,.124],[.364,.096,.124],[.792,.117,.146]]);
    }
  }
}
