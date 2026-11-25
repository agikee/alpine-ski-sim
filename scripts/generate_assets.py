"""Generate high-craft Blender 5.2 .glb assets for Alpine Ski Bowl Simulator.

Coordinate contract (export_yup=True maps Blender (X, Y, Z) -> Three.js (X, Z, -Y)):
  - Up        = +Z_bl  -> +Y_three
  - Forward   = -Y_bl  -> +Z_three
  - Left      = +X_bl  -> +X_three
"""

import math
import os
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
OUT_DIR = os.path.join(PROJECT_ROOT, "public", "assets", "models")


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(
    name: str,
    rgba: tuple[float, float, float, float],
    roughness: float = 0.45,
    metallic: float = 0.0,
    emission: tuple[float, float, float, float] | None = None,
    emission_strength: float = 0.0,
    alpha: float = 1.0,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is not None:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Metallic"].default_value = metallic
        if alpha < 0.999:
            bsdf.inputs["Alpha"].default_value = alpha
            mat.blend_method = "BLEND"
        if emission is not None and emission_strength > 0.0:
            bsdf.inputs["Emission Color"].default_value = emission
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def add_box(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_idx: int = 0,
    bevel: float = 0.0,
) -> None:
    mat = (
        Matrix.Translation(center)
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    )
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_idx
    if bevel > 0.0:
        edges = list({e for f in faces for e in f.edges})
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel,
            offset_type="OFFSET",
            segments=2,
            affect="EDGES",
            clamp_overlap=True,
        )


def add_limb(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    r0: float,
    r1: float,
    segments: int = 12,
    mat_idx: int = 0,
    cap_ends: bool = True,
) -> None:
    delta = p1 - p0
    length = delta.length
    if length < 1e-5:
        return
    mid = (p0 + p1) * 0.5
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(delta.normalized())
    mat = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=r0,
        radius2=r1,
        depth=length,
        matrix=mat,
    )
    for v in ret["verts"]:
        for f in v.link_faces:
            f.material_index = mat_idx


def add_ellipsoid(
    bm: bmesh.types.BMesh,
    center: tuple[float, float, float],
    radii: tuple[float, float, float],
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_idx: int = 0,
    subdivisions: int = 2,
) -> None:
    mat = (
        Matrix.Translation(center)
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
    )
    ret = bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0, matrix=mat)
    for v in ret["verts"]:
        for f in v.link_faces:
            f.material_index = mat_idx


def finalize_bmesh(
    bm: bmesh.types.BMesh,
    name: str,
    materials: list[bpy.types.Material],
    sharp_angle_deg: float = 38.0,
) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    if sharp_angle_deg > 0.0:
        thresh = math.radians(sharp_angle_deg)
        sharp_edges = [
            e
            for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh
        ]
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    for mat in materials:
        obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def export_glb(filename: str) -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_texcoords=True,
    )
    size_kb = os.path.getsize(path) / 1024.0
    print(f"[assets] Exported {filename} ({size_kb:.1f} KB)")


# ---------------------------------------------------------------------------
# 1. SKIER KIT (skier_kit.glb)
# ---------------------------------------------------------------------------
def generate_skier_kit_glb() -> None:
    clear_scene()

    # Materials
    # Keep SkierTorso matte neutral white (Gore-Tex feel, roughness=0.66) for crisp InstancedMesh shell tinting
    mat_shell = make_material("JacketShell", (0.94, 0.95, 0.97, 1.0), roughness=0.66)
    mat_pants = make_material("SkiPantsDark", (0.11, 0.13, 0.17, 1.0), roughness=0.70)
    mat_boots = make_material("AlpineBootShell", (0.17, 0.19, 0.23, 1.0), roughness=0.32, metallic=0.14)
    mat_glove = make_material("LeatherGlove", (0.08, 0.09, 0.11, 1.0), roughness=0.48)
    mat_helmet = make_material("HelmetShell", (0.13, 0.15, 0.19, 1.0), roughness=0.24, metallic=0.06)
    mat_gaiter = make_material("NeckGaiter", (0.08, 0.09, 0.12, 1.0), roughness=0.82)
    mat_goggles = make_material("MirroredGoggles", (0.88, 0.46, 0.12, 1.0), roughness=0.05, metallic=0.94)
    mat_ski_top = make_material("SkiTopSheet", (0.94, 0.95, 0.97, 1.0), roughness=0.22, metallic=0.18)
    mat_ski_base = make_material("SkiEdgeSteel", (0.12, 0.13, 0.16, 1.0), roughness=0.26, metallic=0.52)
    mat_pole = make_material("CarbonPole", (0.14, 0.16, 0.19, 1.0), roughness=0.35, metallic=0.32)
    mat_basket = make_material("PoleBasket", (0.92, 0.34, 0.08, 1.0), roughness=0.5)

    # A. SkierTorso (tailored Gore-Tex shell, smooth shoulder-to-arm flow, waist skirt, hood — pure tintable base)
    bm_torso = bmesh.new()
    # Smooth athletic chest & tapered waist silhouette
    add_ellipsoid(bm_torso, (0.0, -0.05, 1.07), (0.195, 0.135, 0.25), (math.radians(15), 0.0, 0.0), mat_idx=0, subdivisions=2)
    add_limb(bm_torso, Vector((0.0, 0.00, 0.77)), Vector((0.0, -0.02, 0.94)), 0.185, 0.172, segments=14, mat_idx=0)
    # Center front storm flap seam & folded jacket hood behind collar
    add_box(bm_torso, (0.0, -0.172, 1.06), (0.028, 0.022, 0.34), (math.radians(15), 0.0, 0.0), mat_idx=0, bevel=0.005)
    add_ellipsoid(bm_torso, (0.0, -0.02, 1.32), (0.125, 0.088, 0.062), (math.radians(-22), 0.0, 0.0), mat_idx=0, subdivisions=2)
    add_limb(bm_torso, Vector((0.0, -0.10, 1.24)), Vector((0.0, -0.12, 1.35)), 0.108, 0.094, segments=14, mat_idx=0)
    # Compact hydration/avalanche pack silhouette on upper back
    add_box(bm_torso, (0.0, 0.085, 1.12), (0.20, 0.072, 0.28), (math.radians(15), 0.0, 0.0), mat_idx=0, bevel=0.024)
    # Sleeves tucked naturally close to body (seamless shoulder merge, natural bent elbow)
    for side in (-1.0, 1.0):
        sh = Vector((side * 0.165, -0.08, 1.22))
        el = Vector((side * 0.245, -0.14, 1.00))
        cuff = Vector((side * 0.230, -0.31, 0.955))
        add_limb(bm_torso, sh, el, 0.076, 0.056, segments=12, mat_idx=0)
        add_limb(bm_torso, el, cuff, 0.055, 0.048, segments=12, mat_idx=0)
        add_ellipsoid(bm_torso, (el.x, el.y, el.z), (0.054, 0.054, 0.054), (0.0, 0.0, 0.0), mat_idx=0, subdivisions=2)
    finalize_bmesh(bm_torso, "SkierTorso", [mat_shell], sharp_angle_deg=42.0)

    # B. SkierPantsBoots (tailored pants, knee pleats, snow gaiter cuffs, 4-buckle boots + dark leather gloves!)
    bm_legs = bmesh.new()
    add_ellipsoid(bm_legs, (0.0, 0.01, 0.80), (0.17, 0.115, 0.10), (0.0, 0.0, 0.0), mat_idx=0, subdivisions=2)
    for side in (-1.0, 1.0):
        hip = Vector((side * 0.115, 0.01, 0.78))
        knee = Vector((side * 0.135, -0.125, 0.48))
        ankle = Vector((side * 0.140, 0.005, 0.18))
        add_limb(bm_legs, hip, knee, 0.088, 0.070, segments=12, mat_idx=0)
        add_ellipsoid(bm_legs, (knee.x, knee.y - 0.01, knee.z), (0.072, 0.070, 0.068), (0.0, 0.0, 0.0), mat_idx=0, subdivisions=2)
        # Flared ski pant lower cuff covering top of boot
        add_limb(bm_legs, knee, ankle, 0.070, 0.066, segments=12, mat_idx=0)
        # Alpine 4-buckle ski boot cuff & lower shell resting atop ski binding (Z = 0.045)
        add_limb(bm_legs, Vector((side * 0.140, -0.02, 0.25)), Vector((side * 0.140, 0.00, 0.06)), 0.058, 0.055, segments=10, mat_idx=1)
        add_box(bm_legs, (side * 0.140, -0.06, 0.085), (0.105, 0.28, 0.085), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.015)
        # Dark leather gauntlet gloves gripping poles at relaxed wrist position
        cuff = Vector((side * 0.230, -0.29, 0.960))
        wr = Vector((side * 0.225, -0.34, 0.945))
        add_limb(bm_legs, cuff, wr, 0.050, 0.044, segments=10, mat_idx=2)
        add_ellipsoid(bm_legs, (wr.x, wr.y - 0.02, wr.z), (0.044, 0.050, 0.042), (0.0, 0.0, 0.0), mat_idx=2, subdivisions=1)
    finalize_bmesh(bm_legs, "SkierPantsBoots", [mat_pants, mat_boots, mat_glove], sharp_angle_deg=40.0)

    # C. SkierHelmetGoggles (vented helmet + woven goggle strap + mirrored lens + gaiter — zero face skin!)
    bm_head = bmesh.new()
    # Neck gaiter sealing chin & lower face completely
    add_limb(bm_head, Vector((0.0, -0.11, 1.31)), Vector((0.0, -0.14, 1.44)), 0.082, 0.078, segments=14, mat_idx=1)
    # Aerodynamic alpine helmet dome & padded ear covers
    add_ellipsoid(bm_head, (0.0, -0.125, 1.505), (0.118, 0.146, 0.124), (math.radians(-8), 0.0, 0.0), mat_idx=0, subdivisions=2)
    add_box(bm_head, (0.0, -0.115, 1.622), (0.085, 0.15, 0.024), (math.radians(-6), 0.0, 0.0), mat_idx=0, bevel=0.008)
    for side in (-1.0, 1.0):
        add_ellipsoid(bm_head, (side * 0.115, -0.11, 1.44), (0.025, 0.05, 0.055), (0.0, 0.0, 0.0), mat_idx=1, subdivisions=1)
    # Woven goggle strap wrapping smoothly around sides & back of helmet
    add_limb(bm_head, Vector((0.0, -0.09, 1.465)), Vector((0.0, -0.09, 1.505)), 0.125, 0.125, segments=16, mat_idx=1)
    add_box(bm_head, (0.0, 0.02, 1.45), (0.06, 0.028, 0.052), (0.0, 0.0, 0.0), mat_idx=0, bevel=0.008)
    # Wrap-around oversized spherical mirrored ski goggles facing forward (-Y_bl)
    add_box(bm_head, (0.0, -0.245, 1.475), (0.175, 0.055, 0.068), (0.0, 0.0, 0.0), mat_idx=2, bevel=0.020)
    add_ellipsoid(bm_head, (0.0, -0.228, 1.475), (0.098, 0.068, 0.044), (0.0, 0.0, 0.0), mat_idx=2, subdivisions=2)
    finalize_bmesh(bm_head, "SkierHelmetGoggles", [mat_helmet, mat_gaiter, mat_goggles], sharp_angle_deg=42.0)

    # D. SkiBlade (parabolic sidecut 1.72m twin-tip ski with binding towers & brake arms)
    bm_ski = bmesh.new()
    # Narrower underfoot waist + wide tip/tail camber sections
    add_box(bm_ski, (0.0, 0.0, 0.014), (0.092, 0.72, 0.022), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.004)
    add_box(bm_ski, (0.0, -0.44, 0.015), (0.114, 0.38, 0.020), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.004)
    add_box(bm_ski, (0.0, 0.44, 0.015), (0.108, 0.36, 0.020), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.004)
    add_box(bm_ski, (0.0, 0.0, 0.024), (0.090, 1.32, 0.008), (0.0, 0.0, 0.0), mat_idx=0, bevel=0.002)
    # Upturned front shovel tip (-Y_bl)
    add_box(bm_ski, (0.0, -0.75, 0.046), (0.118, 0.24, 0.014), (math.radians(-20), 0.0, 0.0), mat_idx=0, bevel=0.004)
    add_ellipsoid(bm_ski, (0.0, -0.86, 0.088), (0.055, 0.055, 0.012), (math.radians(-30), 0.0, 0.0), mat_idx=0, subdivisions=1)
    # Slight twin-tip rear kick (+Y_bl)
    add_box(bm_ski, (0.0, 0.72, 0.032), (0.108, 0.16, 0.014), (math.radians(12), 0.0, 0.0), mat_idx=0, bevel=0.004)
    # Alpine binding toe & heel towers + folded brake prongs
    add_box(bm_ski, (0.0, -0.17, 0.042), (0.078, 0.12, 0.038), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.006)
    add_box(bm_ski, (0.0, 0.15, 0.046), (0.076, 0.14, 0.044), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.006)
    for side in (-1.0, 1.0):
        add_box(bm_ski, (side * 0.052, 0.18, 0.048), (0.008, 0.12, 0.012), (math.radians(-12), 0.0, 0.0), mat_idx=1)
    finalize_bmesh(bm_ski, "SkiBlade", [mat_ski_top, mat_ski_base], sharp_angle_deg=35.0)

    # E. SkiPolesPair (paired angled carbon poles gripped cleanly at relaxed wrist ±0.225m)
    bm_poles = bmesh.new()
    for side in (-1.0, 1.0):
        grip = Vector((side * 0.225, -0.34, 0.945))
        tip = Vector((side * 0.31, 0.24, 0.14))
        basket = grip.lerp(tip, 0.91)
        add_limb(bm_poles, grip, tip, 0.009, 0.007, segments=8, mat_idx=0)
        add_limb(bm_poles, Vector((grip.x, grip.y - 0.01, grip.z + 0.05)), grip, 0.016, 0.015, segments=8, mat_idx=0)
        # Bright powder basket disc
        add_limb(bm_poles, basket - Vector((0.0, 0.0, 0.005)), basket + Vector((0.0, 0.0, 0.006)), 0.046, 0.046, segments=12, mat_idx=1)
    finalize_bmesh(bm_poles, "SkiPolesPair", [mat_pole, mat_basket], sharp_angle_deg=38.0)

    # F. SnowboardDeck (lengthwise along ±Y_bl: Nose=-Y_bl/+Z_three, Tail=+Y_bl/-Z_three)
    mat_board_top = make_material("SnowboardTopSheet", (0.16, 0.19, 0.24, 1.0), roughness=0.24, metallic=0.18)
    bm_board = bmesh.new()
    # Main cambered waist + subtle twin-tip sidecut
    add_box(bm_board, (0.0, 0.0, 0.012), (0.258, 1.16, 0.014), (0.0, 0.0, 0.0), mat_idx=0, bevel=0.004)
    add_box(bm_board, (0.0, 0.0, 0.005), (0.262, 1.17, 0.005), (0.0, 0.0, 0.0), mat_idx=1, bevel=0.001)
    # Racing stripe down center of deck
    add_box(bm_board, (0.0, -0.08, 0.020), (0.052, 1.06, 0.004), (0.0, 0.0, 0.0), mat_idx=3)
    # Nose rocker (-Y_bl = +Z_three) & Tail rocker (+Y_bl = -Z_three)
    for end_sign in (-1.0, 1.0):
        add_box(
            bm_board,
            (0.0, end_sign * 0.68, 0.036),
            (0.282, 0.24, 0.012),
            (end_sign * 0.24, 0.0, 0.0),
            mat_idx=0,
            bevel=0.004,
        )
        add_ellipsoid(
            bm_board,
            (0.0, end_sign * 0.77, 0.058),
            (0.141, 0.085, 0.009),
            (end_sign * 0.28, 0.0, 0.0),
            mat_idx=0,
            subdivisions=2,
        )
        add_box(
            bm_board,
            (0.0, end_sign * 0.67, 0.029),
            (0.284, 0.23, 0.004),
            (end_sign * 0.24, 0.0, 0.0),
            mat_idx=1,
        )
    # Nose directional accent band
    add_box(bm_board, (0.0, -0.66, 0.041), (0.21, 0.055, 0.005), (-0.24, 0.0, 0.0), mat_idx=3)
    # Dual duck-stance freeride strap bindings (Regular left foot front @ -0.26, right foot rear @ +0.26)
    for y_pos, yaw in ((-0.26, -0.26), (0.26, 0.22)):
        # Baseplate
        add_box(bm_board, (0.0, y_pos, 0.026), (0.14, 0.22, 0.018), (0.0, 0.0, yaw), mat_idx=2, bevel=0.004)
        # Heelside highback (+X_bl is heelside for Regular stance)
        add_box(bm_board, (0.068, y_pos, 0.115), (0.018, 0.125, 0.165), (0.0, -0.14, yaw), mat_idx=2, bevel=0.004)
        # Ankle & toe straps
        add_box(bm_board, (-0.012, y_pos, 0.095), (0.115, 0.125, 0.030), (0.0, 0.22, yaw), mat_idx=4, bevel=0.004)
        add_box(bm_board, (-0.070, y_pos - (0.015 if y_pos < 0 else -0.015), 0.054), (0.055, 0.105, 0.024), (0.0, 0.0, yaw), mat_idx=4, bevel=0.003)
    finalize_bmesh(bm_board, "SnowboardDeck", [mat_board_top, mat_ski_base, mat_boots, mat_basket, mat_gaiter], sharp_angle_deg=38.0)

    # G. BoarderTorso (single white JacketShell material for per-instance tinting; Regular chest faces -X_bl, shoulders open toward downhill -Y_bl)
    bm_btorso = bmesh.new()
    # Relaxed freeride shell jacket (wider hip drape + upper chest)
    add_box(bm_btorso, (0.0, 0.0, 0.90), (0.25, 0.34, 0.22), (0.0, 0.0, -0.32), mat_idx=0, bevel=0.04)
    add_box(bm_btorso, (-0.015, -0.015, 1.12), (0.25, 0.36, 0.28), (0.0, 0.12, -0.44), mat_idx=0, bevel=0.045)
    add_ellipsoid(bm_btorso, (-0.02, -0.02, 1.25), (0.145, 0.20, 0.085), (0.0, 0.12, -0.44), mat_idx=0, subdivisions=2)
    # Front (left) and rear (right) sleeves (shoulder -> elbow)
    l_shoulder = Vector((-0.08, -0.19, 1.24))
    l_elbow = Vector((-0.17, -0.35, 1.07))
    l_fore = Vector((-0.20, -0.45, 1.03))
    r_shoulder = Vector((0.06, 0.17, 1.23))
    r_elbow = Vector((0.05, 0.34, 1.09))
    r_fore = Vector((-0.01, 0.43, 1.06))
    add_limb(bm_btorso, l_shoulder, l_elbow, 0.062, 0.054, segments=10, mat_idx=0)
    add_limb(bm_btorso, l_elbow, l_fore, 0.052, 0.045, segments=10, mat_idx=0)
    add_limb(bm_btorso, r_shoulder, r_elbow, 0.062, 0.054, segments=10, mat_idx=0)
    add_limb(bm_btorso, r_elbow, r_fore, 0.052, 0.045, segments=10, mat_idx=0)
    add_ellipsoid(bm_btorso, tuple(l_shoulder), (0.072, 0.072, 0.072), mat_idx=0, subdivisions=2)
    add_ellipsoid(bm_btorso, tuple(r_shoulder), (0.072, 0.072, 0.072), mat_idx=0, subdivisions=2)
    finalize_bmesh(bm_btorso, "BoarderTorso", [mat_shell], sharp_angle_deg=44.0)

    # H. BoarderLegsBoots (wide athletic freeride stance, dark pants + lace boots + neck gaiter + fingerless mittens)
    bm_blegs = bmesh.new()
    for side_y, yaw, toe_shift in ((-0.26, -0.26, -0.025), (0.26, 0.22, 0.025)):
        # Snowboard boot outsole & toe cap (toes point toward -X_bl = Regular toeside)
        add_box(bm_blegs, (-0.025, side_y + toe_shift * 0.4, 0.052), (0.22, 0.105, 0.062), (0.0, 0.0, yaw), mat_idx=1, bevel=0.015)
        add_limb(
            bm_blegs,
            Vector((0.02, side_y, 0.04)),
            Vector((-0.03, side_y * 0.92, 0.24)),
            0.064,
            0.060,
            segments=10,
            mat_idx=1,
        )
        # Baggy snowboard pants shin & thigh (knees bent toward toeside -X_bl)
        ankle = Vector((-0.03, side_y * 0.90, 0.22))
        knee = Vector((-0.10, side_y * 0.78, 0.50))
        hip = Vector((0.02, side_y * 0.42, 0.84))
        add_limb(bm_blegs, ankle, knee, 0.088, 0.092, segments=10, mat_idx=0)
        add_limb(bm_blegs, knee, hip, 0.095, 0.110, segments=10, mat_idx=0)
        add_ellipsoid(bm_blegs, tuple(knee), (0.095, 0.095, 0.092), mat_idx=0, subdivisions=2)
    # Hip / seat pants block
    add_box(bm_blegs, (0.01, 0.0, 0.84), (0.22, 0.31, 0.15), (0.0, 0.0, -0.32), mat_idx=0, bevel=0.04)
    # Dark neck collar/gaiter base
    add_limb(bm_blegs, Vector((-0.02, -0.02, 1.29)), Vector((-0.02, -0.02, 1.38)), 0.068, 0.060, segments=10, mat_idx=3)
    # Dark mittens at sleeve wrists (kept in BoarderLegsBoots so shell tinting never colors gloves)
    add_ellipsoid(bm_blegs, (-0.22, -0.50, 1.00), (0.046, 0.062, 0.040), (0.0, 0.1, -0.3), mat_idx=2, subdivisions=2)
    add_ellipsoid(bm_blegs, (-0.04, 0.48, 1.04), (0.046, 0.062, 0.040), (0.0, 0.1, 0.25), mat_idx=2, subdivisions=2)
    finalize_bmesh(bm_blegs, "BoarderLegsBoots", [mat_pants, mat_boots, mat_glove, mat_gaiter], sharp_angle_deg=42.0)

    export_glb("skier_kit.glb")


# ---------------------------------------------------------------------------
# 2. CHAIRLIFT SYSTEM (chairlift_system.glb)
# ---------------------------------------------------------------------------
def generate_chairlift_system_glb() -> None:
    clear_scene()

    mat_steel = make_material("GalvanizedSteel", (0.58, 0.61, 0.65, 1.0), roughness=0.38, metallic=0.78)
    mat_dark_steel = make_material("DarkMachinerySteel", (0.14, 0.16, 0.19, 1.0), roughness=0.36, metallic=0.82)
    mat_timber = make_material("TerminalCedar", (0.46, 0.28, 0.15, 1.0), roughness=0.68)
    mat_accent = make_material("LiftSafetyRed", (0.82, 0.14, 0.11, 1.0), roughness=0.34, metallic=0.15)
    mat_glass = make_material("TerminalGlass", (0.16, 0.28, 0.38, 1.0), roughness=0.10, metallic=0.25)
    mat_seat = make_material("SeatUpholstery", (0.11, 0.12, 0.15, 1.0), roughness=0.55)
    mat_bubble = make_material("WeatherBubble", (0.28, 0.62, 0.88, 1.0), roughness=0.08, metallic=0.05, alpha=0.34)
    mat_light = make_material("OperatorBoothGlow", (1.0, 0.82, 0.52, 1.0), roughness=0.25, emission=(1.0, 0.78, 0.42, 1.0), emission_strength=2.2)
    mat_pad_yellow = make_material("TowerPadYellow", (0.94, 0.72, 0.05, 1.0), roughness=0.58)
    mat_pad_navy = make_material("TowerPadNavy", (0.08, 0.15, 0.29, 1.0), roughness=0.62)

    # A. LiftStationTerminal (11m x 7.4m high-speed detachable 6-pack station)
    bm_term = bmesh.new()
    # Heavy twin support columns anchored down to -1.5m for sloped snow seating
    for sx in (-2.5, 2.5):
        for sy in (-3.6, 3.6):
            add_box(bm_term, (sx, sy, 2.1), (0.48, 0.48, 7.2), mat_idx=1, bevel=0.03)
    # Main canopy housing (Z_bl = 5.2 .. 7.4m, clears standing skiers underneath!)
    add_box(bm_term, (0.0, 0.0, 6.1), (7.2, 11.4, 1.45), mat_idx=0, bevel=0.18)
    add_box(bm_term, (0.0, 0.0, 6.95), (7.5, 11.8, 0.42), mat_idx=3, bevel=0.12)
    # Cedar soffit underside & side glazing fascia
    add_box(bm_term, (0.0, 0.0, 5.34), (6.9, 10.9, 0.14), mat_idx=2, bevel=0.02)
    for sx in (-3.55, 3.55):
        add_box(bm_term, (sx, 0.0, 6.12), (0.16, 9.8, 0.92), mat_idx=4, bevel=0.02)
    # Horizontal red bullwheel under drive bay (+Y_bl rear inside terminal)
    add_limb(bm_term, Vector((0.0, 2.2, 4.92)), Vector((0.0, 2.2, 5.26)), 2.95, 2.95, segments=28, mat_idx=3)
    add_limb(bm_term, Vector((0.0, 2.2, 4.78)), Vector((0.0, 2.2, 5.42)), 0.52, 0.52, segments=16, mat_idx=1)
    # Liftie operator glass control cabin on side of loading carpet
    add_box(bm_term, (-4.1, -2.1, 1.45), (2.0, 2.6, 2.9), mat_idx=1, bevel=0.06)
    add_box(bm_term, (-3.9, -2.1, 1.78), (1.75, 2.2, 1.25), mat_idx=5, bevel=0.02)
    add_box(bm_term, (-4.1, -2.1, 2.98), (2.3, 2.9, 0.25), mat_idx=2, bevel=0.04)
    # Rubber loading conveyor deck flush at Z_bl = 0.02
    add_box(bm_term, (0.0, -3.1, 0.02), (3.4, 5.2, 0.16), mat_idx=1, bevel=0.02)
    finalize_bmesh(bm_term, "LiftStationTerminal", [mat_steel, mat_dark_steel, mat_timber, mat_accent, mat_glass, mat_light], sharp_angle_deg=36.0)

    # B. LiftTower (13.5m galvanized pylon + 6.0m cross-arm + sheave roller trains at X_bl = ±2.9m)
    bm_tower = bmesh.new()
    # Weathered octagonal concrete pier tapering cleanly beneath snow line
    mat_concrete = make_material("WeatheredConcrete", (0.42, 0.44, 0.47, 1.0), roughness=0.88)
    add_limb(bm_tower, Vector((0.0, 0.0, -3.2)), Vector((0.0, 0.0, 0.35)), 1.05, 0.72, segments=8, mat_idx=4)
    # Tapered cylindrical pylon
    add_limb(bm_tower, Vector((0.0, 0.0, 0.2)), Vector((0.0, 0.0, 12.6)), 0.50, 0.33, segments=16, mat_idx=0)
    # Cross-arm T-beam spanning ±2.9m haul cables
    add_box(bm_tower, (0.0, 0.0, 12.55), (6.4, 0.46, 0.44), mat_idx=0, bevel=0.04)
    # Diagonal braces
    add_limb(bm_tower, Vector((0.0, 0.0, 10.6)), Vector((-2.1, 0.0, 12.4)), 0.11, 0.11, segments=10, mat_idx=0)
    add_limb(bm_tower, Vector((0.0, 0.0, 10.6)), Vector((2.1, 0.0, 12.4)), 0.11, 0.11, segments=10, mat_idx=0)
    # Sheave roller beams & 6 rubberized wheels on each side (X = ±2.9m)
    for sx in (-2.95, 2.95):
        add_box(bm_tower, (sx, 0.0, 12.62), (0.34, 2.75, 0.24), mat_idx=1, bevel=0.02)
        for i in range(6):
            wy = -1.1 + i * 0.44
            add_limb(bm_tower, Vector((sx - 0.16, wy, 12.82)), Vector((sx + 0.16, wy, 12.82)), 0.17, 0.17, segments=12, mat_idx=1)
    # Maintenance ladder & top walkway railing
    add_limb(bm_tower, Vector((0.0, 0.50, 0.4)), Vector((0.0, 0.40, 12.5)), 0.04, 0.04, segments=8, mat_idx=1)
    add_box(bm_tower, (0.0, 0.35, 13.02), (5.8, 0.65, 0.08), mat_idx=1, bevel=0.01)
    # High-vis yellow & navy cylindrical padded tower safety mattress extending flush into snow
    add_limb(bm_tower, Vector((0.0, 0.0, -0.15)), Vector((0.0, 0.0, 2.05)), 0.65, 0.63, segments=16, mat_idx=2)
    add_limb(bm_tower, Vector((0.0, 0.0, 2.05)), Vector((0.0, 0.0, 2.28)), 0.63, 0.55, segments=16, mat_idx=3)
    # Tower number plate on cross-arm face
    add_box(bm_tower, (0.0, 0.26, 12.56), (0.68, 0.05, 0.54), mat_idx=2, bevel=0.01)
    finalize_bmesh(bm_tower, "LiftTower", [mat_steel, mat_dark_steel, mat_pad_yellow, mat_pad_navy, mat_concrete], sharp_angle_deg=35.0)

    # C. SixPackChair (pivot at cable grip Z_bl = 0.0, bench suspended at Z_bl = -2.35m facing -Y_bl)
    bm_chair = bmesh.new()
    # Grip jaw & spring box at origin (0,0,0)
    add_box(bm_chair, (0.0, 0.0, 0.04), (0.28, 0.44, 0.22), mat_idx=0, bevel=0.03)
    # Curved overhead hanger tube dropping behind seat
    p_top = Vector((0.0, 0.0, -0.05))
    p_bend1 = Vector((0.0, 0.58, -0.55))
    p_bend2 = Vector((0.0, 0.62, -1.78))
    p_seat_spine = Vector((0.0, 0.28, -2.28))
    add_limb(bm_chair, p_top, p_bend1, 0.055, 0.052, segments=10, mat_idx=0)
    add_limb(bm_chair, p_bend1, p_bend2, 0.052, 0.052, segments=10, mat_idx=0)
    add_limb(bm_chair, p_bend2, p_seat_spine, 0.052, 0.048, segments=10, mat_idx=0)
    # 6-passenger padded bench (width 3.25m along X_bl)
    add_box(bm_chair, (0.0, -0.05, -2.36), (3.25, 0.52, 0.12), mat_idx=1, bevel=0.04)
    add_box(bm_chair, (0.0, 0.20, -1.96), (3.25, 0.12, 0.68), mat_idx=1, bevel=0.04)
    # Subtle seat cushion ribs
    for s in range(-2, 3):
        add_box(bm_chair, (s * 0.54 + 0.27 if False else s * 0.54, -0.05, -2.29), (0.04, 0.48, 0.03), mat_idx=0)
    # Safety restraint bar + lower ski footrest
    add_box(bm_chair, (0.0, -0.34, -2.02), (3.12, 0.05, 0.05), mat_idx=2)
    add_box(bm_chair, (0.0, -0.36, -2.74), (3.06, 0.08, 0.04), mat_idx=0)
    add_limb(bm_chair, Vector((-1.42, -0.35, -2.02)), Vector((-1.42, -0.36, -2.74)), 0.025, 0.025, segments=8, mat_idx=0)
    add_limb(bm_chair, Vector((1.42, -0.35, -2.02)), Vector((1.42, -0.36, -2.74)), 0.025, 0.025, segments=8, mat_idx=0)
    # Retracted translucent blue polycarbonate weather bubble visor overhead
    add_box(bm_chair, (0.0, 0.02, -1.44), (3.30, 0.62, 0.22), (math.radians(24), 0.0, 0.0), mat_idx=3, bevel=0.06)
    finalize_bmesh(bm_chair, "SixPackChair", [mat_steel, mat_seat, mat_accent, mat_bubble], sharp_angle_deg=38.0)

    export_glb("chairlift_system.glb")


# ---------------------------------------------------------------------------
# 3. SNOWCAT GROOMER (snowcat_groomer.glb)
# ---------------------------------------------------------------------------
def generate_snowcat_groomer_glb() -> None:
    clear_scene()

    mat_red = make_material("PistenRed", (0.84, 0.09, 0.09, 1.0), roughness=0.26, metallic=0.18)
    mat_track = make_material("RubberTrackBlack", (0.10, 0.11, 0.13, 1.0), roughness=0.72)
    mat_steel = make_material("BladeSteel", (0.48, 0.51, 0.55, 1.0), roughness=0.35, metallic=0.75)
    mat_glass = make_material("CabGlass", (0.10, 0.16, 0.24, 1.0), roughness=0.06, metallic=0.35)
    mat_beacon = make_material("AmberBeacon", (1.0, 0.62, 0.05, 1.0), roughness=0.20, emission=(1.0, 0.58, 0.04, 1.0), emission_strength=4.5)
    mat_headlight = make_material("LedHeadlight", (1.0, 0.96, 0.88, 1.0), roughness=0.12, emission=(1.0, 0.95, 0.85, 1.0), emission_strength=5.5)

    bm = bmesh.new()
    # Twin wide tracks (Z_bl = 0.0 bottom)
    for sx in (-1.52, 1.52):
        add_box(bm, (sx, 0.0, 0.54), (1.42, 4.75, 0.96), mat_idx=1, bevel=0.16)
        for wy in (-1.95, -0.98, 0.0, 0.98, 1.95):
            add_limb(bm, Vector((sx - 0.68, wy, 0.48)), Vector((sx + 0.68, wy, 0.48)), 0.36, 0.36, segments=14, mat_idx=2)
    # Main engine deck & crimson rear platform
    add_box(bm, (0.0, 0.35, 1.24), (2.25, 4.4, 0.62), mat_idx=0, bevel=0.08)
    add_box(bm, (0.0, 1.45, 1.65), (2.10, 2.0, 0.48), mat_idx=2, bevel=0.06)
    # Forward panoramic ROPS glass cab facing -Y_bl
    add_box(bm, (0.0, -1.10, 2.15), (2.05, 2.15, 1.28), (math.radians(-10), 0.0, 0.0), mat_idx=0, bevel=0.12)
    add_box(bm, (0.0, -1.18, 2.22), (1.92, 2.08, 0.92), (math.radians(-10), 0.0, 0.0), mat_idx=3, bevel=0.04)
    # Twin roof amber strobe beacons & front LED light bar
    for sx in (-0.75, 0.75):
        add_limb(bm, Vector((sx, -1.25, 2.78)), Vector((sx, -1.25, 3.04)), 0.12, 0.10, segments=12, mat_idx=4)
        add_box(bm, (sx, -2.22, 1.42), (0.34, 0.08, 0.16), mat_idx=5)
    add_box(bm, (0.0, -2.02, 2.74), (1.55, 0.10, 0.12), mat_idx=5)
    # Heavy articulated 12-way curved front plow blade (-Y_bl)
    add_box(bm, (0.0, -3.05, 0.62), (5.4, 0.24, 1.05), (math.radians(14), 0.0, 0.0), mat_idx=2, bevel=0.04)
    add_box(bm, (-2.85, -2.85, 0.62), (0.72, 0.22, 1.02), (math.radians(14), 0.0, math.radians(-22)), mat_idx=2, bevel=0.04)
    add_box(bm, (2.85, -2.85, 0.62), (0.72, 0.22, 1.02), (math.radians(14), 0.0, math.radians(22)), mat_idx=2, bevel=0.04)
    add_limb(bm, Vector((0.0, -2.0, 0.85)), Vector((0.0, -3.0, 0.65)), 0.18, 0.14, segments=10, mat_idx=0)
    # Wide rear AlpinFlex corduroy tiller & comb bar (+Y_bl, spans ~10.4m for visible grooming wake!)
    add_box(bm, (0.0, 3.25, 0.34), (10.4, 0.78, 0.44), mat_idx=0, bevel=0.05)
    add_box(bm, (0.0, 3.72, 0.16), (10.6, 0.46, 0.14), (math.radians(-8), 0.0, 0.0), mat_idx=1, bevel=0.02)
    add_limb(bm, Vector((0.0, 2.35, 0.88)), Vector((0.0, 3.20, 0.45)), 0.16, 0.14, segments=10, mat_idx=2)

    finalize_bmesh(bm, "SnowcatGroomer", [mat_red, mat_track, mat_steel, mat_glass, mat_beacon, mat_headlight], sharp_angle_deg=36.0)
    export_glb("snowcat_groomer.glb")


# ---------------------------------------------------------------------------
# 4. ALPINE PROPS (alpine_props.glb)
# ---------------------------------------------------------------------------
def generate_alpine_props_glb() -> None:
    clear_scene()

    mat_bark = make_material("SpruceBark", (0.24, 0.16, 0.11, 1.0), roughness=0.92)
    mat_pine = make_material("SpruceNeedles", (0.07, 0.18, 0.11, 1.0), roughness=0.84)
    mat_snowcap = make_material("BranchSnowCap", (0.94, 0.96, 0.99, 1.0), roughness=0.58)
    mat_net = make_material("SafetyNetOrange", (0.98, 0.34, 0.04, 1.0), roughness=0.52)
    mat_pole = make_material("FlexPoleWhite", (0.92, 0.94, 0.96, 1.0), roughness=0.38)
    mat_sign_yellow = make_material("SlowSignYellow", (0.96, 0.76, 0.06, 1.0), roughness=0.45)
    mat_sign_black = make_material("SlowSignStripe", (0.09, 0.10, 0.12, 1.0), roughness=0.45)
    mat_rfid_alu = make_material("RfidAluminum", (0.68, 0.72, 0.76, 1.0), roughness=0.28, metallic=0.8)
    mat_rfid_blue = make_material("RfidBlue", (0.08, 0.38, 0.84, 1.0), roughness=0.35)
    mat_rfid_led = make_material("RfidGreenLed", (0.12, 0.96, 0.44, 1.0), roughness=0.2, emission=(0.12, 0.96, 0.44, 1.0), emission_strength=3.0)

    # A. FrostedSpruce (layered snow-capped high-alpine conifer, root extends to Z_bl = -0.9m)
    bm_tree = bmesh.new()
    add_limb(bm_tree, Vector((0.0, 0.0, -0.9)), Vector((0.0, 0.0, 9.8)), 0.30, 0.04, segments=8, mat_idx=0)
    tiers = [
        (1.9, 2.85, 2.2, 0.0),
        (3.4, 2.55, 2.1, 0.45),
        (4.9, 2.20, 2.0, 0.95),
        (6.4, 1.82, 1.8, 1.35),
        (7.8, 1.38, 1.65, 1.85),
        (9.1, 0.92, 1.45, 2.35),
        (10.3, 0.48, 1.25, 2.75),
    ]
    for z_mid, rad, h, rot_z in tiers:
        rot_m = Matrix.Translation((0.0, 0.0, z_mid)) @ Matrix.Rotation(rot_z, 4, "Z")
        ret_p = bmesh.ops.create_cone(
            bm_tree,
            cap_ends=True,
            cap_tris=False,
            segments=7,
            radius1=rad,
            radius2=rad * 0.14,
            depth=h,
            matrix=rot_m,
        )
        for v in ret_p["verts"]:
            for f in v.link_faces:
                f.material_index = 1
        # Sculpted white snow-cap sitting slightly higher & narrower over boughs
        snow_m = Matrix.Translation((0.0, 0.0, z_mid + 0.16)) @ Matrix.Rotation(rot_z + 0.18, 4, "Z")
        ret_s = bmesh.ops.create_cone(
            bm_tree,
            cap_ends=False,
            cap_tris=False,
            segments=7,
            radius1=rad * 0.88,
            radius2=rad * 0.09,
            depth=h * 0.84,
            matrix=snow_m,
        )
        for v in ret_s["verts"]:
            for f in v.link_faces:
                f.material_index = 2
    finalize_bmesh(bm_tree, "FrostedSpruce", [mat_bark, mat_pine, mat_snowcap], sharp_angle_deg=44.0)

    # B. OrangeSafetyNet (8.0m FIS B-netting panel between twin poles, buried down to -0.5m)
    bm_net = bmesh.new()
    for px in (-3.9, -1.3, 1.3, 3.9):
        add_limb(bm_net, Vector((px, 0.0, -0.55)), Vector((px, 0.0, 2.05)), 0.055, 0.048, segments=8, mat_idx=1)
        add_limb(bm_net, Vector((px, 0.0, 0.90)), Vector((px, 0.0, 1.45)), 0.065, 0.065, segments=8, mat_idx=0)
    # Horizontal webbing straps + vivid lattice fence mesh
    for hz in (0.35, 0.90, 1.45, 1.90):
        add_box(bm_net, (0.0, 0.0, hz), (7.86, 0.06, 0.14), mat_idx=0)
    for i in range(-14, 15):
        bx = i * 0.27
        add_box(bm_net, (bx, 0.0, 1.12), (0.065, 0.04, 1.56), (0.0, math.radians(24), 0.0), mat_idx=0)
        add_box(bm_net, (bx, 0.0, 1.12), (0.065, 0.04, 1.56), (0.0, math.radians(-24), 0.0), mat_idx=0)
    finalize_bmesh(bm_net, "OrangeSafetyNet", [mat_net, mat_pole], sharp_angle_deg=35.0)

    # C. SlowBannerSign (3.4m yellow/black warning banner on padded stakes)
    bm_slow = bmesh.new()
    for sx in (-1.65, 1.65):
        add_limb(bm_slow, Vector((sx, 0.0, -0.55)), Vector((sx, 0.0, 2.15)), 0.06, 0.052, segments=8, mat_idx=0)
    add_box(bm_slow, (0.0, 0.0, 1.48), (3.24, 0.075, 1.05), mat_idx=1, bevel=0.02)
    for stripe_x in (-1.15, -0.38, 0.38, 1.15):
        add_box(bm_slow, (stripe_x, 0.0, 1.90), (0.34, 0.09, 0.19), mat_idx=2)
        add_box(bm_slow, (stripe_x, 0.0, 1.06), (0.34, 0.09, 0.19), mat_idx=2)
    finalize_bmesh(bm_slow, "SlowBannerSign", [mat_net, mat_sign_yellow, mat_sign_black], sharp_angle_deg=35.0)

    # D. RfidCorralGate (RFID lift ticket wicket gate pair)
    bm_gate = bmesh.new()
    for sx in (-0.42, 0.42):
        add_box(bm_gate, (sx, 0.0, 0.55), (0.14, 0.34, 1.20), mat_idx=0, bevel=0.02)
        add_box(bm_gate, (sx, 0.0, 0.88), (0.16, 0.28, 0.28), mat_idx=1, bevel=0.01)
        add_box(bm_gate, (sx, -0.18, 1.08), (0.12, 0.04, 0.10), mat_idx=2)
    add_box(bm_gate, (0.0, 0.0, 1.22), (0.98, 0.12, 0.16), mat_idx=1, bevel=0.02)
    finalize_bmesh(bm_gate, "RfidCorralGate", [mat_rfid_alu, mat_rfid_blue, mat_rfid_led], sharp_angle_deg=35.0)

    # E. PisteMarkerPole (2.35m resort trail-edge fiberglass marker with high-vis black/yellow top sleeve)
    bm_pole = bmesh.new()
    add_limb(bm_pole, Vector((0.0, 0.0, -0.45)), Vector((0.0, 0.0, 1.88)), 0.036, 0.032, segments=8, mat_idx=0)
    add_limb(bm_pole, Vector((0.0, 0.0, 1.88)), Vector((0.0, 0.0, 2.28)), 0.036, 0.034, segments=8, mat_idx=1)
    add_limb(bm_pole, Vector((0.0, 0.0, 2.02)), Vector((0.0, 0.0, 2.16)), 0.038, 0.038, segments=8, mat_idx=2)
    finalize_bmesh(bm_pole, "PisteMarkerPole", [mat_net, mat_sign_yellow, mat_sign_black], sharp_angle_deg=35.0)

    export_glb("alpine_props.glb")


# ---------------------------------------------------------------------------
# 5. MOUNTAIN LODGE CHALET (mountain_lodge.glb)
# ---------------------------------------------------------------------------
def generate_mountain_lodge_glb() -> None:
    clear_scene()

    mat_stone = make_material("GneissStone", (0.28, 0.29, 0.31, 1.0), roughness=0.90)
    mat_timber = make_material("LarchTimber", (0.38, 0.22, 0.12, 1.0), roughness=0.72)
    mat_dark_wood = make_material("TrimTimber", (0.18, 0.11, 0.07, 1.0), roughness=0.68)
    mat_window = make_material("WarmLodgeWindow", (0.14, 0.19, 0.26, 1.0), roughness=0.08, metallic=0.25, emission=(1.0, 0.72, 0.34, 1.0), emission_strength=0.42)
    mat_roof_snow = make_material("RoofSnowDrift", (0.95, 0.97, 1.0, 1.0), roughness=0.55)

    bm = bmesh.new()
    # Heavy stone foundation extending to Z = -2.2m so chalet sits cleanly on any mountain contour
    add_box(bm, (0.0, 0.0, 0.2), (14.8, 10.6, 4.8), mat_idx=0, bevel=0.08)
    # Upper larch timber lodge body
    add_box(bm, (0.0, 0.0, 4.1), (14.4, 10.2, 3.4), mat_idx=1, bevel=0.08)
    # Sun terrace deck cantilevered forward (-Y_bl) with timber railings
    add_box(bm, (0.0, -7.2, 2.25), (16.4, 4.8, 0.32), mat_idx=2, bevel=0.04)
    for sx in (-7.2, -3.6, 0.0, 3.6, 7.2):
        add_box(bm, (sx, -9.2, 0.2), (0.38, 0.38, 4.3), mat_idx=0)
    add_box(bm, (0.0, -9.45, 2.95), (16.2, 0.12, 0.14), mat_idx=2)
    # Panoramic chalet windows with dark structural mullions
    for wx in (-4.4, -1.6, 1.6, 4.4):
        add_box(bm, (wx, -5.12, 3.75), (1.9, 0.16, 1.8), mat_idx=3, bevel=0.02)
        add_box(bm, (wx, -5.18, 3.75), (0.08, 0.18, 1.82), mat_idx=2)
        add_box(bm, (wx, 5.12, 3.75), (1.9, 0.16, 1.8), mat_idx=3, bevel=0.02)
        add_box(bm, (wx, 5.18, 3.75), (0.08, 0.18, 1.82), mat_idx=2)
    for wy in (-2.4, 2.4):
        add_box(bm, (-7.22, wy, 3.85), (0.16, 2.2, 1.6), mat_idx=3, bevel=0.02)
        add_box(bm, (-7.28, wy, 3.85), (0.18, 0.08, 1.62), mat_idx=2)
        add_box(bm, (7.22, wy, 3.85), (0.16, 2.2, 1.6), mat_idx=3, bevel=0.02)
        add_box(bm, (7.28, wy, 3.85), (0.18, 0.08, 1.62), mat_idx=2)
    # Gable pitched timber roof + thick snowdrift cap
    add_box(bm, (-4.1, 0.0, 6.75), (9.2, 12.2, 0.38), (0.0, math.radians(-26), 0.0), mat_idx=2, bevel=0.05)
    add_box(bm, (4.1, 0.0, 6.75), (9.2, 12.2, 0.38), (0.0, math.radians(26), 0.0), mat_idx=2, bevel=0.05)
    add_box(bm, (-4.1, 0.0, 7.08), (9.0, 12.0, 0.42), (0.0, math.radians(-26), 0.0), mat_idx=4, bevel=0.14)
    add_box(bm, (4.1, 0.0, 7.08), (9.0, 12.0, 0.42), (0.0, math.radians(26), 0.0), mat_idx=4, bevel=0.14)
    # Front/back triangular gable wall infill & glowing loft window
    add_box(bm, (0.0, 0.0, 6.2), (6.8, 9.8, 2.2), mat_idx=1, bevel=0.05)
    add_box(bm, (0.0, -4.95, 6.35), (2.8, 0.16, 1.3), mat_idx=3, bevel=0.02)
    # Stone chimney
    add_box(bm, (4.6, 2.4, 7.5), (1.35, 1.35, 4.4), mat_idx=0, bevel=0.05)

    finalize_bmesh(bm, "AlpineChalet", [mat_stone, mat_timber, mat_dark_wood, mat_window, mat_roof_snow], sharp_angle_deg=36.0)
    export_glb("mountain_lodge.glb")


def main() -> None:
    generate_skier_kit_glb()
    generate_chairlift_system_glb()
    generate_snowcat_groomer_glb()
    generate_alpine_props_glb()
    generate_mountain_lodge_glb()


if __name__ == "__main__":
    main()
