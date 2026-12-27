"""Downloads ARO's look kit assets into /opt/aro-assets at image build time (see handler.py, KIT_SCRIPT).

Every file is CC0 (public domain): HDRIs and textures from Poly Haven (polyhaven.com) and ambientCG (ambientcg.com).
Each download is checked against its SHA-256, so the image always holds exactly these files.

    hdri/<name>.hdr                          2k HDRIs: lighting and reflections for a whole scene
    textures/<name>/{color,roughness,normal}.jpg   2k PBR materials (normal maps are OpenGL style)

Run: python3 fetch_assets.py [dest]   (dest defaults to /opt/aro-assets)
"""
import hashlib, io, os, sys, time, urllib.request, zipfile

PH = "https://dl.polyhaven.org/file/ph-assets"
AMBIENT = "https://ambientcg.com/get?file="

HDRIS = {  # name: (Poly Haven asset, sha256 of the 2k .hdr)
    "studio": ("studio_small_09", "36724313c0fc66dab126ff90f081b85a0b1ef47be65eda1417bd20b033f0573f"),
    "day": ("kloofendal_48d_partly_cloudy_puresky", "5244534e9cf5b606f2ff513aa00ddb161b0a4826ffd88a0d3bd03ac29247d198"),
    "sunset": ("qwantani_dusk_2_puresky", "440d1b5d29c79bea0985a13777642df6829e80399602a9d5f39bc20203ae6d1b"),
    "night": ("rogland_clear_night", "6f4f09d4385c5774a0d093882b053d97eb63fa331b3878c8e66707426eb031b9"),
}
POLYHAVEN_TEXTURES = {  # name: (Poly Haven asset, {map: sha256})
    "wood": ("wood_table_001",
        {"color": "63ae5cd186197b40f18bc020fe2b652bb08df4d9fc6240c6cbf8a7e3bc32c096", "roughness": "c788876d80e4d96598590631f8de92447fb1b0ba1265a812514ee717d270ac3e", "normal": "d56f02c911391267ddc6adc92e8a5bc29b9803196e8d57ad5b9702e6c842dc28"}),
    "concrete": ("concrete_floor_02",
        {"color": "b08a20dcb306d08ee7f4a05ec216b19b7fd37e95745998ec5f81ecedaac1f0e9", "roughness": "cb539b0f8fdc8c63241683e01c923eb040fa701ec4c60cff27b674294746ae67", "normal": "ce12d18f283f884f4be6f6c110f81582376049caada1e226958659d3d5fbaae1"}),
    "rock": ("rock_face_03",
        {"color": "644ee79df7ffbf5f6afc330b64dd3f33794bab8820915fe61ffe0c88ecfd7ece", "roughness": "9ca3e9e196685f702328f24d66f039b72f5330fc35cf2a2c265cfa50a7916301", "normal": "a498cef4ba6191f6959b6d03fb835263c77271948264a289af24497ab7111dec"}),
    "ground": ("forrest_ground_01",
        {"color": "e4d557ff61a0b42712a58e8a2e91c6010738977d4e172b7af47abd7d406ae735", "roughness": "e09258c7f055156a7607f1b21dccf38c7efd847e7d030271d5ffcc4a722df37d", "normal": "aa23fa930c6303490f842f7c016c19d838263e8e4538d42508a9332e3fd76b69"}),
    "brick": ("red_brick_03",
        {"color": "c37ef11bb94a533d1c758c5c7d7199264e90f19b23946766c7c59aa189c11ff6", "roughness": "54cbcc8acdbdfbc0a38407509ef72058ef5847b5713e689fa37ce9cc504c41c1", "normal": "3bcb8714c450369915a9608a9e5318433a5e5df932184519bdbfd993dec16a9f"}),
    "asphalt": ("asphalt_02",  # the road under ARO's showcase films
        {"color": "28f5ba8690553f192c0e5e1a5ff40f34765b4b93f4cc7059b1a3e9c795b6c28c", "roughness": "b9a516b61b7040a9245ac206642d5f767ad9589a0169c4a1668221429e8a998c", "normal": "ffe49db71a0fd34c1e259625df66a302a237597d6ef655307987ec4e45bc6f21"}),
    "sand": ("coast_sand_01",
        {"color": "e1c37ea8b4282fda612b0584d864ca4eef2da28c2fa9f3930cad9209414eb979", "roughness": "93caeb7332d1593702d97a59040ce178a27c9d705b30c55413e0d2507e09a762", "normal": "e5b1430c751727c8ab0332adfd8960c48342936146de258aa9b7736630cdbb62"}),
    "bark": ("bark_brown_02",  # the trees of the look kit (aro_tree)
        {"color": "285051e34826ace29f4ab438ad35cc1201b2aae0a6157a5f3c0bf6667bbc539e", "roughness": "adafcab150c1ca99150c77198329e251437dc00fa1f66019f75624366926996e", "normal": "aaba4529c3167a7811b4dbf5b4327d054a166c2fc8ea08ebd249a2692adace41"}),
    "bark_pine": ("pine_bark",
        {"color": "741f333ab9f8a0996d8a53905b5ac792fab77d7ccb8cac5fbaed8c99b9f6abd5", "roughness": "a86618f6358a97410b15d226d0b3d52bb203aed8d9a29cfa355769b95df94d03", "normal": "e91d024441a698523472ef2001be2eade2f73005d798466c7acd3ec5d585667f"}),
}
AMBIENTCG_TEXTURES = {  # name: (ambientCG asset, {map: sha256 of the file inside the 2K-JPG zip})
    "marble_black": ("Marble006",
        {"color": "cdb95bab77e422c604bd73c2a723c13b617d406bb9dcd971015b839d9c4b4077", "roughness": "7bc9c2f2067026d045542f1ce4b1b0c75cc0dbd63e6fbfa1b5e2c6ca54c65b5d", "normal": "e8b828cdcf3f58277219cf64a56bc69bebd09b96f43c5935c070b39d50948b02"}),
    "marble_white": ("Marble021",
        {"color": "8eae10b9fa829a88458a076cff1235da48aa2aaf3ab043535cce59ec5bce1fbf", "roughness": "26287d257dd85cbab6b3828b609ea9df955ce84691d2898514f208cab3492489", "normal": "00ff3e14c44e35dfb05c171355c9b332364a0a94d7026ebd49e33bc8a75aa0bd"}),
    "metal_brushed": ("Metal032",
        {"color": "f444c07a08de291049d0dda880d6fca9faae4b172f293f604c87e5e96ad30370", "roughness": "8a0570593c028cf0eca32a0107d7bc936817f0de7076f1b8b8f48ea7745aee27", "normal": "b84a0bfe4639b7e3fac36d04adf1844e0e2654f987a36ece5c966ad77921cd27"}),
    "grass": ("Grass004",
        {"color": "735b141c8f1972e70a45879424f1238fea9f887324173097785f4ac36e67e9a3", "roughness": "c449fdf1e779eb7be5a19c1d58ee28cc155ed0523a141b151f3cbc843c4ae2e3", "normal": "15ccad231764049d6581a52076d02bb6b627df77895cb0508e4017d8a4877fef"}),
}
PH_MAPS = {"color": "diff", "roughness": "rough", "normal": "nor_gl"}
AMBIENT_MAPS = {"color": "Color", "roughness": "Roughness", "normal": "NormalGL"}


def fetch(url: str, want: str, label: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "aro-sandbox-image-build"})
    for wait in (5, 20, 60, 0):  # the servers are sometimes out of reach for a moment
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                data = r.read()
            break
        except OSError as err:
            if not wait:
                raise
            print(f"{label}: {err}; trying again in {wait} s", flush=True)
            time.sleep(wait)
    if want != "-":
        check(data, want, label)
    return data


def check(data: bytes, want: str, label: str) -> None:
    got = hashlib.sha256(data).hexdigest()
    if got != want:
        sys.exit(f"{label}: checksum {got} does not match {want}")


def main(dest: str) -> None:
    os.makedirs(f"{dest}/hdri", exist_ok=True)
    for name, (asset, sha) in HDRIS.items():
        data = fetch(f"{PH}/HDRIs/hdr/2k/{asset}_2k.hdr", sha, f"hdri {name}")
        with open(f"{dest}/hdri/{name}.hdr", "wb") as f:
            f.write(data)
    for name, (asset, shas) in POLYHAVEN_TEXTURES.items():
        os.makedirs(f"{dest}/textures/{name}", exist_ok=True)
        for kind, suffix in PH_MAPS.items():
            data = fetch(f"{PH}/Textures/jpg/2k/{asset}/{asset}_{suffix}_2k.jpg", shas[kind], f"texture {name} {kind}")
            with open(f"{dest}/textures/{name}/{kind}.jpg", "wb") as f:
                f.write(data)
    for name, (asset, shas) in AMBIENTCG_TEXTURES.items():
        os.makedirs(f"{dest}/textures/{name}", exist_ok=True)
        # The zip itself may be rebuilt by ambientCG, so the files inside it are checked instead.
        z = zipfile.ZipFile(io.BytesIO(fetch(f"{AMBIENT}{asset}_2K-JPG.zip", "-", f"texture {name}")))
        for kind, suffix in AMBIENT_MAPS.items():
            data = z.read(f"{asset}_2K-JPG_{suffix}.jpg")
            check(data, shas[kind], f"texture {name} {kind}")
            with open(f"{dest}/textures/{name}/{kind}.jpg", "wb") as f:
                f.write(data)
    with open(f"{dest}/CREDITS.txt", "w", encoding="utf-8") as f:
        f.write("ARO look kit assets. All CC0 (public domain).\n")
        for name, (asset, _) in HDRIS.items():
            f.write(f"hdri/{name}.hdr: Poly Haven '{asset}' https://polyhaven.com/a/{asset}\n")
        for name, (asset, _) in POLYHAVEN_TEXTURES.items():
            f.write(f"textures/{name}: Poly Haven '{asset}' https://polyhaven.com/a/{asset}\n")
        for name, (asset, _) in AMBIENTCG_TEXTURES.items():
            f.write(f"textures/{name}: ambientCG '{asset}' https://ambientcg.com/view?id={asset}\n")
    os.system(f"chmod -R a+rX {dest}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/opt/aro-assets")
