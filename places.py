"""Researched facts about local settings, so stories use places students really know.

Sources (checked Dec 2026): Wikipedia "Moncada, Tarlac"; moncadatarlac.gov.ph (economic sector,
heritage highlights, festival pages); Inquirer, Manila Bulletin, Daily Tribune, PIA and Tarlakenyo
reports on the Moncada Kamote Festival. Only facts found in these sources are listed. Where sources
disagree (for example the founding year) the fact is left out.
"""

MONCADA = """Moncada, Tarlac (use these real facts; do not invent other facts about the town):
- A 1st class farming town in northern Tarlac, Central Luzon, about 29 km north of Tarlac City and
  153 km north of Manila. MacArthur Highway passes through the town proper (the town hall is on it).
  Neighbours: San Manuel (north), Anao (east), Paniqui (south), Camiling (west).
- About 66,900 people (2024 census) in 37 barangays, e.g. Poblacion 1 to 4, Ablang-Sapang, Aringin,
  Atencio, Banaoang East and West, Baquero Norte and Sur, Burgos, Calamay, Calapan, Camangaan East and
  West, Camposanto, Capaoayan, Lapsing, Mabini, Maluac, Rizal, San Juan, San Julian, San Leon,
  San Pedro, San Roque, Santa Lucia East and West, Santa Maria, Santa Monica, Tolega Norte and Sur,
  Tubectubang, Villa.
- People speak Ilocano, Kapampangan and Pangasinan, plus Tagalog and English. A greeting such as
  "Naimbag nga aldaw!" (Ilocano, good day) can appear; keep other text in the requested language.
- Kamote (sweet potato) is the town's pride: Moncada grows about half of all the kamote in Tarlac.
  The yearly Kamote Festival (first held February 2024) has a kamote cooking contest, and local
  kamote products include Don Benito sweet potato wine (for adults only, never for children) and
  "Ice Kreamote", a sweet potato ice cream. Puto Moncada is a well-known local delicacy.
- Farms grow palay (rice, the main crop, wet and dry season), yellow corn, vegetables (tomato, onion,
  garlic, eggplant, squash, monggo, ampalaya, okra), root crops, sugarcane, a little tobacco, and in
  the past many watermelons and melons. Many families are farmers; many keep backyard chickens.
- Real places: Luis Morales Park (the town plaza, with fountains, marble tables and benches), the
  Morales Ancestral House (an old Spanish-era wood-and-brick house beside the plaza on the highway),
  Saint Raymund Nonnatus Parish Church, the Moncada Town Hall, the new Moncada Public Market (about
  500 stalls), Moncada National High School, Moncada North and South Central Schools, and the site
  of the old railway station (the trains are gone; it is now a neighbourhood, and an old ticket from
  Moncada to Manila survives). There are farm resorts in barangays such as Capaoayan and Santa Maria.
- Celebrations: the town fiesta on the second weekend of February with the Fiesta sa Moncada night
  bazaar, the Kamote Festival in February, Pasko sa Moncada night bazaar in December, the feast of the
  patron saint San Ramon (Saint Raymund Nonnatus) on August 31. The town was once called San Ramon.
- History students can be proud of: an old story says the name comes from "muscada", a kind of
  tobacco once grown here. Luis Morales of Moncada became congressman (1912) and governor of Tarlac
  (1922). Macario Peralta, a World War II hero, later became a senator.
- Good problem ideas: kilos of kamote harvested per barangay, sacks of palay, prices at the public
  market, sharing Puto Moncada or kamote cue, tricycle rides between barangays, distances along
  MacArthur Highway to Paniqui or Tarlac City, planting rows in a palayan, fountain and plaza
  measurements at Luis Morales Park, festival booths and prizes.
- Real photos of Moncada (use these exact words as image_query; each gives a photo of the real place):
  "Moncada church", "Moncada town hall", "Moncada plaza", "Moncada public market", "Moncada highway",
  "Moncada school", "Moncada barangay road", "kamote", "rice field". Use them only where they fit."""

# Story settings shown in the Make form. Moncada first: it is the home town of the students.
SETTINGS = {
    "Moncada, Tarlac: our town (let the AI choose the story)": MONCADA,
    "Moncada: Kamote Festival": MONCADA,
    "Moncada: fiesta at Luis Morales Park": MONCADA,
    "Moncada: market day at the public market": MONCADA,
    "Moncada: harvest time in the palayan and kamote fields": MONCADA,
    "Moncada: mystery of the old train station": MONCADA,
}


def notes_for(theme: str) -> str:
    return SETTINGS.get(theme, "")


# Friendly image_query words -> exact Wikimedia Commons photos of the real places (all freely licensed).
PHOTOS = {
    "moncada church": "Moncada Church, Tarlac, Aug 2026 (1).jpg",
    "moncada town hall": "Moncada Town Hall, Tarlac, Aug 2026 (1).jpg",
    "moncada plaza": "FvfTarlac0164 01.JPG",
    "moncada public market": "Moncada Public Market Town.JPG",
    "moncada highway": "McArthur Highway, Moncada, Tarlac, Aug 2026 (1).jpg",
    "moncada school": "Moncada South Central Elementary School, Tarlac, Aug 2026.jpg",
    "moncada barangay road": "34Atencio Aringin Mabini, Moncada, Tarlac 01.jpg",
    "kamote": "Raw sweet potato.jpg",
}
