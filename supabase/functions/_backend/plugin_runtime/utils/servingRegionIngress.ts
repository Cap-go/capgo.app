import type { ServingRegion } from './servingRegions.ts'

/**
 * Packed 3-letter uppercase IATA codes per region (each string's length is a
 * multiple of 3). Kept packed instead of a `{ AAA: 'EU', ... }` object literal
 * so the minified 32 KB Cloudflare Snippet stays ~2.2 KB smaller.
 *
 * Unknown colos intentionally return `undefined` (fail closed for restricted
 * serving policies; unrestricted snippet routing falls back to `request.cf`
 * coordinates).
 */
export const REGION_COLOS: Readonly<Record<ServingRegion, string>> = {
  // Europe (59)
  EU: 'ADBAMSARNATHBCNBEGBODBRUBTSBUDCDGCPHDMEDUBDUSFCOFRAGOTGVAHAM'
    + 'HELISTKBPKEFKIVLCALEDLHRLISLJULUXLYSMADMANMLAMRSMSQMUCMXPOSL'
    + 'OTPPMOPRGPRNRIXSKGSKPSOFSTRTBSTIATLLTXLVIEVNOWAWWROZAGZRH',
  // North America, Central America & Northern Caribbean (70)
  NA: 'ABQANCATLAUSBGIBGRBNABOSBUFCLECLTCMHCVGDENDFWDTWEWRFSDGDLGUA'
    + 'HNLIADIAHINDJAXKINLASLAXMCIMEMMEXMIAMSPMTYOKCOMAORDORFPDXPHL'
    + 'PHXPITPTYQRORDURICSANSAPSATSDQSEASFOSJCSJOSJUSLCSMFSTISTLTGU'
    + 'TLHTPAYHZYOWYULYVRYWGYXEYYCYYZ',
  // South America & Southern Caribbean (51)
  SA: 'ARIARUASUBAQBELBNUBOGBSBCAWCCPCFCCGBCLOCNFCORCWBEZEFLNFORGEO'
    + 'GIGGNDGRUGYEGYNITJJDOJOILIMLPBMAOMDENQNNVTPBMPMWPOAPOSQWJRAO'
    + 'RECSCLSJKSJPSODSSAUDIUIOVCPVIXXAP',
  // Oceania (13)
  OC: 'ADLAKLBNECBRCHCHBAMELNOUPERPPTSUVSYDWLG',
  // South & Central Asia -> Mumbai (39)
  AS_INDIA: 'AGRAIPAKXALAAMDBBIBDQBLRBOMCCUCGPCJBCMBCNNCOKDACDELDYUFRUHYD'
    + 'ISBIXCJAIJRGKHIKJAKNUKTMLHELUHMAAMLENAGNQZPATPBHPNQTEZUDR',
  // East Asia & Micronesia -> Tokyo (13)
  AS_JAPAN: 'CTSFUKGUMICNKHHKIXKOJNGONRTOKASDJTPEULN',
  // Greater China & Southeast Asia -> Hong Kong (58)
  HK: 'ACXAVABHYBKKBWNCANCEBCGDCGKCGOCGYCKGCNXCRKCSXCTUCZXDADDLCDPS'
    + 'FOCFUOHAKHANHGHHKGHYNJHBJOGJXGKCHKHNKMGKULKWELHWLYAMFMMLGMNL'
    + 'NNGPKXPNHSGNSHASINSJWSZXTAOTENTNATYNURTVTEWUHXFNXIYXNN',
  // Africa (34)
  AF: 'AAEABJACCADDALGASKCAICPTCZLDARDKRDLADUREBBFIHGBEHREJIBJNBKGL'
    + 'LADLLWLOSLUNMBAMPMMRUNBOORNOUARUNTNRTUNWDH',
  // Middle East & South Caucasus -> Doha (22)
  ME: 'AMMBAHBEYBGWBSRDMMDOHDXBEBLEVNGYDHFAISUJEDKWILLKMCTNJFRUHTLV'
    + 'XNHZDM',
}

export const COLO_REGIONS: Readonly<Record<string, ServingRegion>> = (() => {
  const map: Record<string, ServingRegion> = Object.create(null)
  for (const [region, codes] of Object.entries(REGION_COLOS) as [ServingRegion, string][]) {
    for (let i = 0; i < codes.length; i += 3)
      map[codes.slice(i, i + 3)] = region
  }
  return map
})()

export function trustedIngressRegion(colo: unknown): ServingRegion | undefined {
  return typeof colo === 'string' ? COLO_REGIONS[colo] : undefined
}
