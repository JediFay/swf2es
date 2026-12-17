// A host asks about declarations without calling the SWF. Keep these plain
// snapshots independent of the lifetime of the runtime and its objects.
import type { ClassDesc, TypeRef } from "./descriptors.js";
import { formatClassName, NS_Public, publicNs } from "./names.js";
import { signatureOf } from "./natives/describe.js";
import {
  BIND_Const,
  BIND_Get,
  BIND_Method,
  BIND_Set,
  BIND_Var,
  type Traits,
  VectorRef,
} from "./traits.js";

type Access = "readonly" | "writeonly" | "readwrite";

interface Parameter {
  type: string;
  optional: boolean;
}

export interface TypeDescription {
  name: string;
  bases: string[];
  constructorParameters: Parameter[];
  properties: {
    name: string;
    declaredBy: string;
    type: string;
    access: Access;
  }[];
  methods: {
    name: string;
    declaredBy: string;
    returnType: string;
    parameters: Parameter[];
  }[];
  /** For a class, the members its instances have, without constructing one. */
  instance: TypeDescription | null;
}

// Only the built-in Vectors need translation. A trailing $ on a user's
// class can be part of its name.
function displayName(name: string): string {
  return name.startsWith("__AS3__.vec::Vector$") && !name.endsWith("$")
    ? formatClassName(name)
    : name;
}

// Resolving a signature's ClassRef can run a lazy script initializer.
function declaredName(type: TypeRef): string {
  if (type === null || typeof type === "string") {
    return type ?? "*";
  }

  if (type instanceof VectorRef) {
    return `__AS3__.vec::Vector.<${declaredName(type.param)}>`;
  }

  return type.ns.uri ? displayName(`${type.ns.uri}::${type.name}`) : type.name;
}

function parameters(types: TypeRef[], required: number): Parameter[] {
  return types.map((type, i) => ({ type: declaredName(type), optional: i >= required }));
}

export function inspectType(t: Traits, version: number, instance?: Traits): TypeDescription {
  const typeName = displayName((instance ?? t).name);
  const bases: string[] = [];
  const properties: TypeDescription["properties"] = [];
  const methods: TypeDescription["methods"] = [];
  const seen = new Set<string>();
  const owners = new Set([t]);
  for (const owner of owners) {
    // Visit each linked ancestor once. Resolving a pending interface
    // could run a script, so leave those out of this snapshot.
    if (owner.isInterface) {
      for (const parent of owner.interfaces) {
        owners.add(parent);
      }
    } else if (owner.base) {
      owners.add(owner.base);
    }

    const declaredBy = owner === t ? typeName : displayName(owner.name);
    if (owner !== t) {
      bases.push(declaredBy);
    }

    // An interface declares methods in its own namespace. Implementations
    // also have a public binding, so only include that one on classes.
    const uri = owner.isInterface ? owner.name.replace("::", ":") : "";

    // As Traits.find for a public name, the first visible binding wins.
    for (const [name, list] of owner.bindings) {
      if (seen.has(name)) {
        continue;
      }

      let binding = 0;
      for (const b of list) {
        if (b.version > version) {
          continue;
        }

        if (b.ns === publicNs || (uri && b.ns.kind === NS_Public && b.ns.uri === uri)) {
          binding = b.value;
          break;
        }
      }

      if (!binding) {
        continue;
      }

      seen.add(name);
      const id = binding >> 3;
      const kind = binding & 7;
      if (kind === BIND_Method) {
        const [, [result, args, required]] = signatureOf(owner, id);
        methods.push({
          name,
          declaredBy,
          returnType: declaredName(result),
          parameters: parameters(args, required),
        });
        continue;
      }

      let type: TypeRef;
      if (kind === BIND_Var || kind === BIND_Const) {
        type = owner.slotType(id);
      } else {
        const [, [result, args]] = signatureOf(owner, kind === BIND_Set ? id + 1 : id);
        type = kind === BIND_Set ? (args[0] ?? null) : result;
      }

      let access: Access = "readwrite";
      if (kind === BIND_Const || kind === BIND_Get) {
        access = "readonly";
      } else if (kind === BIND_Set) {
        access = "writeonly";
      }

      properties.push({ name, declaredBy, type: declaredName(type), access });
    }
  }

  // Vector.<T> specializations share Vector.<*>'s descriptor, including
  // the constructor, but have fresh instance traits.
  const ctor = instance ? null : (t.ctor ?? (t.cls?.$desc as ClassDesc | undefined)?.ctor);
  return {
    name: typeName,
    bases,
    constructorParameters: ctor ? parameters(...ctor) : [],
    properties,
    methods,
    instance: instance ? inspectType(instance, version) : null,
  };
}
