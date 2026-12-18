# Builds a Principled BSDF material from the maps in this folder and assigns it
# to the selected mesh. Blender 3.6+ (tested with Blender 5.x).
#   GUI:      Scripting workspace > Open > load_in_blender.py > Run Script
#   Terminal: blender --python load_in_blender.py
import os

import bpy

NAME = "__MATERIAL_NAME__"


def folder():
    try:
        text = bpy.context.space_data.text
        if text and text.filepath:
            return os.path.dirname(bpy.path.abspath(text.filepath))
    except AttributeError:
        pass
    return os.path.dirname(os.path.abspath(__file__))


def image(path, colour):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    return img


def build(directory):
    mat = bpy.data.materials.get(NAME) or bpy.data.materials.new(NAME)
    if mat.node_tree is None:  # Blender < 5 creates materials without nodes
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (900, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (550, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    def tex(suffix, colour, y):
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = image(os.path.join(directory, f"{NAME}_{suffix}.png"), colour)
        node.location = (-450, y)
        node.label = suffix
        return node

    albedo = tex("albedo", True, 400)
    ao = tex("occlusion", False, 120)
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.location = (150, 300)
    nt.links.new(albedo.outputs["Color"], mix.inputs[6])
    nt.links.new(ao.outputs["Color"], mix.inputs[7])
    nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])

    rough = tex("rough", False, -160)
    nt.links.new(rough.outputs["Color"], bsdf.inputs["Roughness"])
    metal = tex("metal", False, -440)
    nt.links.new(metal.outputs["Color"], bsdf.inputs["Metallic"])

    normal = tex("normal", False, -720)
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.location = (150, -650)
    nt.links.new(normal.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    height = tex("displace", False, -1000)
    disp = nt.nodes.new("ShaderNodeDisplacement")
    disp.location = (550, -700)
    disp.inputs["Midlevel"].default_value = 0.5
    disp.inputs["Scale"].default_value = 0.05
    nt.links.new(height.outputs["Color"], disp.inputs["Height"])
    nt.links.new(disp.outputs["Displacement"], out.inputs["Displacement"])
    if hasattr(mat, "displacement_method"):
        mat.displacement_method = "BOTH"
    return mat


material = build(folder())
obj = bpy.context.active_object
if obj is not None and obj.type == "MESH":
    if obj.data.materials:
        obj.data.materials[0] = material
    else:
        obj.data.materials.append(material)
    print(f"Assigned {material.name} to {obj.name}")
else:
    print(f"Created material {material.name}; select a mesh and assign it.")
