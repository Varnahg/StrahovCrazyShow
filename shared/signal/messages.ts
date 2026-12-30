/** Three fictional accounts. The same words are used on paper, at pickup
 * and in the accessible archive. Slots are fixed even when found out of order. */
const stories = [
  [
    "Kláro, někdo na vrátnici vrátil můj klíč. Pořád ho držím v ruce.",
    "Na dvojce mi otevřel cizí kluk. Měl na sobě moji mikinu.",
    "Schovala jsem se za trojkou. Na druhé straně zdi dýchá někdo se mnou.",
    "Volá na mě máma. Slyším ji i v mobilu. Prosí mě, ať za tím hlasem nejdu.",
    "Když se na něj dívám, stojí. Kláro, já už musím mrknout.",
    "Ve čtyřce se někdo učí můj hlas. Už umí i můj smích.",
    "Kláro, už vím, jak tě máma volá domů. Dnes mi otevřeš.",
    "Jestli zazvoním, nepouštěj mě dovnitř. Já už jsem nahoře.",
  ],
  [
    "Adame, kdo nás zapsal do knihy návštěv? Je tam i čas, kdy zmizíme.",
    "Vrátný říká, že jsem přišla sama. Koho jsem celou cestu držela za ruku?",
    "Mezi pětkou a šestkou jsem se zastavil. Můj stín šel dál.",
    "V klubovně na šestce někdo počítá schody. Vždycky skončí u mých dveří.",
    "Adame, odchod už jsem ti zapsal. Teď si pro tebe jdu.",
    "Na Sedmičce dohráli. Ze zamčené šatny mi pořád někdo tleská.",
    "Adam mi mává z okna. Adam stojí vedle mě. Oba se usmívají.",
    "Na vrátnici zbyla jen kniha. Píšu do ní a zespodu mi někdo vede ruku.",
  ],
  [
    "Eliško, po cestě na osmičku jsem ztratila botu. Teď v ní někdo chodí po stropě.",
    "Na devítce v sušárně visí moje šaty. Vždyť je mám právě na sobě.",
    "Tři rány do topení znamenaly dobrou noc. Teď klepou ze skříně.",
    "Pod dveřmi leží tenhle lístek. Jak se tam dostal? Ještě ho píšu.",
    "Vrátná mi půjčila deku. Když jsem se ohlédla, za sklem nikdo neseděl.",
    "Zhasla jsem na desítce. Pod peřinou mi svítí cizí mobil. Volám mu já.",
    "Eliško, vyndej mě z té fotky nad stolem. Každou noc je blíž.",
    "Eliško, pod postel už se nedívej. Ležím hned vedle tebe.",
  ],
] as const;

export function signalMessage(mapIndex:number,noteId:number):string {
  const text=stories[mapIndex]?.[noteId];
  if(!Number.isInteger(mapIndex)||!Number.isInteger(noteId)||typeof text!=="string")
    throw new RangeError("Neznámý vzkaz na koleji");
  return text;
}

// Only the intruder's three messages use red ink, independent of collection order.
const threats=new Set<string>([stories[0][6],stories[1][4],stories[2][7]]);
export const isSignalThreat=(text:string)=>threats.has(text);
