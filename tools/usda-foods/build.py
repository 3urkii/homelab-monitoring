"""Build private/fitness-foods.json.gz from USDA SR Legacy (SR28) ASCII files.

Usage:
  python3 tools/usda-foods/build.py <SR28 dir with FOOD_DES.txt, NUT_DATA.txt, WEIGHT.txt> /tmp/foods.json
  gzip -9 -n -c /tmp/foods.json > private/fitness-foods.json.gz

Each line is one food: [ndb_id, name, food_group(2 digits), [nutrients per 100 g], [[measure, grams], ...]].
Nutrient order must match NUTRIENTS in lib/fitness.js and NUT in private/fitness.html.
Missing values stay null (unknown), not 0. Baby foods (group 0300) are left out.
SR28 is public domain (USDA ARS); one mirror is https://github.com/maxsu/USDA-SR28.
"""
import sys, json, collections
src=sys.argv[1]; out=sys.argv[2]
def rows(f):
    for line in open(f"{src}/{f}",encoding="latin1"):
        yield [x.strip("~") for x in line.rstrip("\r\n").split("^")]
# SR28 nutrient numbers: energy, protein, fat, carbs, fiber, Ca, Fe, Mg, P, K, Na, Zn, Cu, Mn, Se,
# vit A RAE, E, D (µg), K, C, B1, B2, B3, B5, B6, folate DFE, B12, choline, ALA, EPA, DHA
N=["208","203","204","205","291","301","303","304","305","306","307","309","312","315","317","320","323","328","430","401","404","405","406","410","415","435","418","421","851","629","621"]
idx={n:i for i,n in enumerate(N)}
foods={}
for r in rows("FOOD_DES.txt"):
    if r[1]=="0300": continue
    foods[r[0]]=[r[2],int(r[1][:2]),[None]*len(N),[]]
for r in rows("NUT_DATA.txt"):
    if r[0] in foods and r[1] in idx:
        v=float(r[2]); foods[r[0]][2][idx[r[1]]]=float(f"{v:.3g}") if v else 0
for r in rows("WEIGHT.txt"):
    if r[0] in foods and len(foods[r[0]][3])<4:
        amt=float(r[2]); g=float(r[4])
        a=("%g"%amt)+" "+r[3]
        foods[r[0]][3].append([a,round(g,1)])
with open(out,"w") as f:
    f.write("[\n"+",\n".join(json.dumps([k]+v,separators=(",",":"),ensure_ascii=False) for k,v in foods.items())+"\n]\n")
print(len(foods))
