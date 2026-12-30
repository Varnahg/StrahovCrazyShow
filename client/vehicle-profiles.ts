import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";
import type { Panels } from "./vehicle-body";
import { Finish } from "./vehicle-finish";

type Point = [number,number,number];
type Surface = (x:number,y:number,offset?:number)=>Point;
// Paired vertices on the same curved skin as the headlamps. X is a fraction
// of the half-width, Y a fraction of bumper height, offsets are metres.
type Rib = [x:number, bottom:number, top:number, depth?:number];
const black=0x0b121c, metal=0x758594, bright=0xc6d4df;

/** Stamp the outboard ducts, reveal edges and diffuser directly into the
 * opaque close shell. The emitters, plate and tailpipes are separate inserts. */
export function apron(p:Panels,m:VehicleModel,front:boolean,point:Surface,paint:number) {
  const rs=m===VEHICLES.octavia, sedan=m===VEHICLES.m5;
  for(const s of [-1,1]) {
    const band=(lower:number,upper:number,finish:Finish,lowDepth:number,highDepth:number,rows:Rib[])=>{
      let a:Point|undefined,b:Point|undefined;
      for(const [x,y,Y,d=0] of rows){
        const c=point(s*x,y,lowDepth+d),e=point(s*x,Y,highDepth+d);
        if(a&&b)p.face([a,c,e,b],lower,[0,0,front?1:-1],upper,finish);
        a=c;b=e;
      }
    };
    const duct=(rows:Rib[])=>band(black,0x151d27,Finish.Trim,.017,.016,rows);
    const edge=(rows:Rib[])=>band(0x243040,0x556475,Finish.Trim,.022,.031,rows);
    if(front&&rs) {
      // One low, wide opening, with chamfered side curtains and narrow fog strips.
      duct([[0,.134,.44],[.28,.134,.44],[.48,.134,.433],[.57,.14,.399],
        [.7,.14,.489],[.8,.14,.536],[.881,.133,.557]]);
      for(let j=0;j<4;j++) {
        const h=.19+j*.059;
        edge([[0,h,h+.016],[.28,h,h+.016],[.548,h-.004,h+.012]]);
      }
      band(black,0x37414f,Finish.Trim,.047,.034,[[.54,.133,.379],[.607,.13,.442],[.654,.184,.426]]);
      band(0x46525f,bright,Finish.Lens,.033,.036,[[.637,.241,.287],[.76,.252,.304],[.845,.27,.325]]);
      edge([[.55,.401,.437],[.654,.428,.475],[.773,.511,.558],[.878,.553,.581]]);
      band(black,0x303948,Finish.Trim,.072,.054,[[0,.013,.153],[.41,.016,.148],
        [.68,.02,.162],[.813,.032,.198],[.891,.136,.269]]);
    } else if(front&&sedan) {
      // Swept M5 front apron with a painted strut between two deep inlets.
      duct([[0,.154,.37],[.316,.154,.37],[.425,.177,.361],[.504,.235,.355]]);
      duct([[.542,.255,.358],[.606,.203,.408],[.709,.182,.412],[.801,.181,.38],[.856,.19,.319]]);
      for(const h of [.213,.258,.303]){
        edge([[0,h,h+.012],[.237,h,h+.012],[.429,h+.005,h+.015]]);
        edge([[.621,h+.012,h+.026],[.73,h,h+.014],[.804,h-.005,h+.01]]);
      }
      band(0x233d68,paint,Finish.Enamel,.055,.024,[[.375,.126,.161],[.48,.12,.225],[.52,.166,.39],
        [.553,.183,.32],[.613,.128,.202],[.746,.125,.179],[.847,.119,.162]]);
      band(black,paint,Finish.Enamel,.063,.034,[[0,.014,.119],[.26,.014,.121],[.48,.046,.138],
        [.6,.024,.143],[.79,.019,.146],[.858,.029,.161]]);
      // Brows sweep up over the two circular projectors.
      band(0x3e4f62,bright,Finish.Alloy,.024,.03,[[.351,.863,.91],[.486,.913,.949],
        [.67,.922,.961],[.8,.94,.976],[.9,.953,.972]]);
    } else if(front) {
      // The Wildtrak's lower skid plate rises to meet the grey grille.
      band(0x232933,0x535f68,Finish.Trim,.016,.018,[[0,.115,.39],[.446,.115,.405],
        [.6,.13,.467],[.75,.142,.5],[.908,.147,.508]]);
      band(0x66707a,bright,Finish.Alloy,.066,.032,[[0,.018,.156],[.31,.021,.156],
        [.449,.045,.157],[.565,.14,.253]]);
      for(const x of [.046,.154,.262])band(black,0x384051,Finish.Trim,.07,.057,[[x,.052,.11],[x+.065,.052,.11]]);
      band(black,0x141923,Finish.Trim,.024,.027,[[.596,.145,.266],[.645,.135,.39],
        [.768,.137,.43],[.849,.16,.395],[.866,.229,.322]]);
      band(0x7d91a2,0xe1ecf5,Finish.Lens,.032,.035,[[.645,.19,.26],[.801,.199,.27]]);
      edge([[.634,.339,.372],[.749,.387,.421],[.834,.369,.403]]);
    } else if(rs) {
      // Continuous reflector over the diffuser, with a folded lip at each outlet.
      duct([[0,.097,.248],[.388,.098,.25],[.529,.103,.273],[.725,.093,.265],[.841,.12,.188]]);
      band(0x890f20,0xf43e36,Finish.Lens,.023,.027,[[0,.283,.316],[.291,.283,.316],
        [.563,.278,.312],[.698,.281,.322],[.803,.309,.343]]);
      for(const x of [.12,.291,.363])band(black,0x38414f,Finish.Trim,.064,.03,
        [[x,.046,.202],[x+.022,.068,.216]]);
      edge([[.392,.228,.255],[.53,.252,.278],[.686,.249,.273],[.725,.169,.207]]);
      band(paint,0x39424e,Finish.Enamel,.011,.024,[[0,.61,.654],[.28,.61,.654],[.391,.599,.629]]);
    } else if(sedan) {
      // Recessed plate housing in the boot lid and a central diffuser between
      // the paired pipes. Keep the four outlets in front of this backing.
      band(0x294975,0x1c3455,Finish.Trim,.012,.02,[[0,.382,.664],[.294,.381,.665],[.407,.405,.627]]);
      band(0x567eb4,paint,Finish.Enamel,.022,.013,[[0,.658,.704],[.287,.659,.708],[.431,.61,.697]]);
      duct([[0,.041,.262],[.289,.042,.254],[.377,.075,.216],[.444,.085,.293],
        [.581,.084,.294],[.671,.106,.23],[.768,.137,.164]]);
      edge([[0,.231,.254],[.283,.228,.247],[.374,.199,.221]]);
      band(0x2b4469,paint,Finish.Enamel,.051,.021,[[.662,.074,.231],[.723,.091,.189],[.857,.08,.2]]);
    } else {
      // Pressed tailgate with side reveals, a folded top rail and step bumper.
      band(0x8e421c,paint,Finish.Enamel,.024,.015,[[0,.485,.553],[.471,.486,.554],[.568,.526,.586]]);
      band(0x853c1b,paint,Finish.Enamel,.013,.022,[[.56,.516,.796],[.606,.471,.846],[.632,.452,.881]]);
      band(black,0x454954,Finish.Trim,.025,.031,[[0,.943,.999],[.31,.944,.999],
        [.54,.943,.999],[.735,.943,.999],[.91,.944,.999]]);
      band(0x1c232d,0x555f69,Finish.Trim,.058,.02,[[0,.052,.132],[.27,.048,.132],[.361,.042,.291],
        [.547,.044,.309],[.776,.047,.291],[.895,.12,.261]]);
      edge([[.36,.293,.311],[.598,.302,.327],[.787,.284,.307],[.873,.253,.276]]);
    }
  }
}

/** A continuous lip sits on the actual curved lid, instead of bridging
 * the rear corners with a straight box floating above the sheet metal. */
export function deckLip(p:Panels,at:Surface,rs:boolean,paint:number) {
  const finish=rs?Finish.Trim:Finish.Enamel;
  const top=rs?0x363f4b:paint;
  const section=(x:number)=>{
    const tip=at(x,1), rise=(rs?.062:.033)*(1-.68*x**4);
    const fore=at(x,rs?.75:.924);
    const crown:Point=[tip[0],tip[1]+rise,tip[2]-(rs?.021:.008)];
    const lip:Point=[tip[0],tip[1]+rise*.65,tip[2]-(rs?.024:.01)];
    return [fore,crown,lip,tip];
  };
  let prev=section(-.909);
  const normals:Point[]=[[0,1,0],[0,0,-1],[0,-1,-1]];
  p.face(prev,top,[-1,0,0],top,finish);
  for(let i=1;i<=16;i++){
    const next=section(.909*(i/8-1));
    for(let j=0;j<3;j++)
      p.face([prev[j],next[j],next[j+1],prev[j+1]],j===1?top:black,normals[j],top,finish);
    prev=next;
  }
  p.face(prev,top,[1,0,0],top,finish);
}

/** Hollow, bevelled load-box support. The central stop strip is mounted
 * on the existing crosspiece between the left and right roof endpoints. */
export function sail(p:Panels,s:number,roof:Point,belt:Point) {
  const [x,y,z]=roof,[X,Y,Z]=belt;
  const outer:Point[]=[roof,[x,y-.01,z-.196],[s*.842,Y+.1,Z-.613],[s*.858,Y,Z-.666],belt];
  const inner:Point[]=[[x+s*.008,y-.124,z-.067],[x+s*.008,y-.124,z-.174],
    [s*.806,Y+.175,Z-.401],[s*.823,Y+.13,Z-.429],[s*.823,Y+.13,Z-.061]];
  const inset=([u,v,w]:Point):Point=>[u-s*.076,v,w];
  for(let i=0;i<outer.length;i++) {
    const j=(i+1)%outer.length;
    const a=outer[i],b=outer[j],c=inner[j],d=inner[i];
    p.face([a,b,c,d],0x38414b,[s,0,0],metal,Finish.Alloy);
    p.face([inset(a),inset(b),inset(c),inset(d)],black,[-s,0,0],0x333e47,Finish.Trim);
    p.face([d,c,inset(c),inset(d)],black,[0,0,1],metal,Finish.Trim);
    p.face([a,b,inset(b),inset(a)],metal,[0,1,-1],0x333e47,Finish.Alloy);
  }
  // Full bed cap from the double cab to the folded rail above the tailgate.
  const tail=-(VEHICLES.ranger.length/2-.157);
  p.box(X-s*.056,Y+.001,(Z+tail)/2,.118,.043,Z-tail,0x272d36);
}

/** Flared rocker, aerodynamic blade or raised tread. Keep the RS lower than
 * the racing stripes, which start .29 m above the road. */
export function rocker(p:Panels,m:VehicleModel,s:number,length:number,paint:number) {
  const rs=m===VEHICLES.octavia, pickup=m===VEHICLES.ranger;
  const edge=m.width/2, bottom=m.clearance, half=length/2;
  const skin=pickup?0x222933:rs?black:paint;
  const top=pickup?.102:rs?.063:.129;
  const rib=(u:number):Point[]=>{
    const z=half*u, lift=u**4;
    const x=edge-(pickup?.004:rs?.017:.023)-lift*.014;
    return [[s*(x-.142),bottom,z],[s*x,bottom+.013,z],
      [s*x,bottom+top*(pickup?.63:.54)+lift*.008,z],
      [s*(x-(pickup?.019:.036)),bottom+top+lift*(rs?.005:.024),z],
      [s*(x-.14),bottom+top,z]];
  };
  const normal:Point=[s,0,0];
  let a=rib(-1);
  p.face(a,skin,[0,0,-1]);
  for(const u of [-.8,0,.8,1]){
    const b=rib(u);
    for(let i=0;i<4;i++){
      const step=pickup&&i===2;
      p.face([a[i],b[i],b[i+1],a[i+1]],step?metal:i===1?black:skin,
        i===0?[0,-1,0]:i===3?[0,1,0]:normal,step?bright:skin,step?Finish.Alloy:rs||pickup?Finish.Trim:Finish.Enamel);
    }
    a=b;
  }
  p.face(a,skin,[0,0,1]);
}
