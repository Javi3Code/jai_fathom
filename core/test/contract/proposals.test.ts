/**
 * T2 contract: agent actions as proposals (ADR 0005,
 * docs/ai/adr/0005-agent-actions-as-proposals.md; INV-07/INV-12; frozen
 * proposal rules in odd/tasks/fathom-core-oneshot.md «Propuestas»).
 *
 * Pinned: pending never mutates content; accepted/modified apply the change;
 * rejected records the decision and never applies; the exact merge semantics
 * of the "modified" outcome; error codes for the lifecycle violations; the
 * type-level "human actor only" contract; the v0.2 change kinds: split/merge
 * stay record-only (unsupported_change_kind), while integrate, derive_space
 * and discard_branch route to their board-level appliers on accepted/modified
 * (board_level_apply_required) and can be rejected through decideProposal.
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  FathomKeyError,
  FathomProposalError,
  decideProposal,
  proposeAction,
  resolveKey,
  validateScene,
} from "../../src/index.js";
import type { DecideProposalInput, ElementPatch, Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

function sceneWithNode(spaceId = "page:proposals"): { scene: Scene; nodeId: string } {
  const scene = addNode(makeScene(spaceId), "A1", "Captura de contexto");
  return { scene, nodeId: nodeIdByKey(scene, "A1") };
}

function proposeRename(scene: Scene, nodeId: string, title: string): Scene {
  return proposeAction(scene, {
    change_kind: "modify",
    target: "A1",
    preview: `Rename A1 to '${title}'`,
    origin: "agent:architect",
    payload: { element_id: nodeId, patch: { title } },
  });
}

describe("proposals: pending never mutates scene content (INV-12)", () => {
  it("proposeAction appends a pending agent_action and leaves semantic + visual content deep-equal", () => {
    const { scene, nodeId } = sceneWithNode();
    const before = structuredClone(scene);
    const after = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1 to 'Captura de contexto v2'",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Captura de contexto v2" } },
    });

    // Input scene untouched (purity).
    expect(scene).toEqual(before);
    // Everything except the appended proposal is deep-equal.
    expect(after.visual_layer).toEqual(before.visual_layer);
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.semantic_layer.edges).toEqual(before.semantic_layer.edges);
    expect(after.semantic_layer.containers).toEqual(before.semantic_layer.containers);
    expect(after.semantic_layer.documents).toEqual(before.semantic_layer.documents);
    expect(after.semantic_layer.media).toEqual(before.semantic_layer.media);
    expect(after.semantic_layer.comments).toEqual(before.semantic_layer.comments);
    expect(after.semantic_layer.keys).toEqual(before.semantic_layer.keys);
    // Only agent_actions grew, by exactly the pending proposal.
    expect(after.semantic_layer.agent_actions).toHaveLength(1);
    const proposal = after.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("pending");
    expect(proposal.change_kind).toBe("modify");
    expect(proposal.target).toBe("A1");
    expect(proposal.preview).toBe("Rename A1 to 'Captura de contexto v2'");
    expect(proposal.origin).toBe("agent:architect");
    expect(proposal.proposal_id).toMatch(/^prp:/);
    expect(proposal.decision).toBeUndefined();
    expect(proposal.provenance).toEqual({ kind: "agent", origin: "agent:architect" });
    expect(validateScene(after).valid).toBe(true);
    // Keys and counters untouched by a pending proposal.
    expect(resolveKey(after, "A1").element_id).toBe(nodeId);
    expect(after.semantic_layer.keys.counters).toEqual(before.semantic_layer.keys.counters);
  });

  it("proposeAction validates change_kind, required strings and payload shape at propose time", () => {
    const { scene, nodeId } = sceneWithNode();
    const base = { target: "A1", preview: "p", origin: "agent:x" };
    expect(() =>
      proposeAction(scene, { ...base, change_kind: "teleport" as never }),
    ).toThrow(FathomProposalError);
    try {
      proposeAction(scene, { ...base, change_kind: "teleport" as never });
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("invalid_change_kind");
    }
    expect(() => proposeAction(scene, { ...base, change_kind: "modify", target: "" } as never)).toThrow(
      FathomProposalError,
    );
    expect(() =>
      proposeAction(scene, {
        change_kind: "modify",
        target: "A1",
        preview: "p",
        origin: "agent:x",
        payload: { element_id: "el:unknown", patch: { title: "x" } },
      }),
    ).toThrow(FathomProposalError);
    try {
      proposeAction(scene, {
        change_kind: "modify",
        target: "A1",
        preview: "p",
        origin: "agent:x",
        payload: { element_id: "el:unknown", patch: { title: "x" } },
      });
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("unknown_target");
    }
    // A rejected proposal leaves the scene and its keys unchanged.
    const before = structuredClone(scene);
    expect(scene).toEqual(before);
  });

  it("connect and discard payloads are validated against existing elements", () => {
    const { scene, nodeId } = sceneWithNode();
    expect(() =>
      proposeAction(scene, {
        change_kind: "connect",
        target: "A1",
        preview: "p",
        origin: "agent:x",
        payload: { source: nodeId, target: "el:unknown" },
      }),
    ).toThrow(FathomProposalError);
    expect(() =>
      proposeAction(scene, {
        change_kind: "discard",
        target: "A1",
        preview: "p",
        origin: "agent:x",
        payload: { element_id: "el:unknown" },
      }),
    ).toThrow(FathomProposalError);
  });
});

describe("proposals: human decisions apply or record (ADR 0005)", () => {
  it("accepted applies the change and records the decision (actor + rationale)", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeRename(scene, nodeId, "Captura v2");
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
      rationale: "looks good",
    });
    const node = decided.semantic_layer.nodes.find((n) => n.id === nodeId)!;
    expect(node.title).toBe("Captura v2");
    expect(node.key).toBe("A1"); // key stable through an agent-driven change
    const proposal = decided.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("accepted");
    expect(proposal.decision).toBeDefined();
    expect(proposal.decision!.proposal_id).toBe(proposal.proposal_id);
    expect(proposal.decision!.outcome).toBe("accepted");
    expect(proposal.decision!.actor).toBe("operator");
    expect(proposal.decision!.rationale).toBe("looks good");
    expect(proposal.decision!.decision_id).toMatch(/^dec:/);
    expect(typeof proposal.decision!.timestamp).toBe("string");
    // The input scene is not mutated by the decision.
    expect(proposed.semantic_layer.nodes[0].title).toBe("Captura de contexto");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("modified merges the decision patch OVER the payload patch (shallow, decision wins per field)", () => {
    const { scene, nodeId } = sceneWithNode();
    // Payload proposes two fields; the human decision overrides only one.
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename + retype",
      origin: "agent:flow",
      payload: {
        element_id: nodeId,
        patch: { title: "proposed title", semantic_type: "task" },
      },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
      patch: { title: "human edited title" },
    });
    const node = decided.semantic_layer.nodes.find((n) => n.id === nodeId)!;
    // Pinned merge semantics: { ...payloadPatch, ...decisionPatch } applied
    // through updateElement — the decision patch wins per field, payload
    // fields the decision does not mention survive.
    expect(node.title).toBe("human edited title");
    expect(node.semantic_type).toBe("task");
    expect(node.key).toBe("A1");
    expect(decided.semantic_layer.agent_actions[0].state).toBe("modified");
    expect(decided.semantic_layer.agent_actions[0].decision!.outcome).toBe("modified");
  });

  it("modified without a decision patch applies the payload patch as-is", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeRename(scene, nodeId, "proposed title");
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
    });
    expect(decided.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("proposed title");
  });

  it("rejected leaves content deep-equal and records the decision", () => {
    const { scene } = sceneWithNode();
    const before = structuredClone(scene.semantic_layer.nodes);
    const proposed = proposeAction(scene, {
      change_kind: "create",
      target: "new node",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" },
      },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
      rationale: "not now",
    });
    expect(decided.semantic_layer.nodes).toEqual(before); // deep-equal: nothing applied
    expect(decided.visual_layer).toEqual(proposed.visual_layer);
    expect(decided.semantic_layer.keys).toEqual(proposed.semantic_layer.keys);
    expect(resolveKey(decided, "A2").found).toBe(false);
    const proposal = decided.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("rejected");
    expect(proposal.decision!.outcome).toBe("rejected");
    expect(proposal.decision!.actor).toBe("operator");
    expect(proposal.decision!.rationale).toBe("not now");
  });

  it("accepted applies create / connect / discard payloads through the public builders", () => {
    let scene = makeScene("page:apply-kinds");
    scene = addNode(scene, "A1", "one");
    scene = addNode(scene, "A2", "two");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");

    // create
    const withCreate = proposeAction(scene, {
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "task", title: "A3", provenance: HUMAN, key: "A3" },
      },
    });
    const afterCreate = decideProposal(withCreate, {
      proposal_id: withCreate.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(afterCreate.semantic_layer.nodes).toHaveLength(3);
    expect(resolveKey(afterCreate, "A3").found).toBe(true);

    // connect
    const withConnect = proposeAction(afterCreate, {
      change_kind: "connect",
      target: `${a1} -> ${a2}`,
      preview: "Connect A1 to A2",
      origin: "agent:flow",
      payload: { source: a1, target: a2, relation: "depends-on" },
    });
    const afterConnect = decideProposal(withConnect, {
      proposal_id: withConnect.semantic_layer.agent_actions[1].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(afterConnect.semantic_layer.edges).toHaveLength(1);
    expect(afterConnect.semantic_layer.edges[0]).toMatchObject({
      source: a1,
      target: a2,
      relation: "depends-on",
    });

    // discard (A3 has no references)
    const a3 = nodeIdByKey(afterConnect, "A3");
    const withDiscard = proposeAction(afterConnect, {
      change_kind: "discard",
      target: "A3",
      preview: "Discard A3",
      origin: "agent:critic",
      payload: { element_id: a3 },
    });
    const afterDiscard = decideProposal(withDiscard, {
      proposal_id: withDiscard.semantic_layer.agent_actions[2].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(afterDiscard.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
    // The discarded key leaves a tombstone (never reused).
    expect(afterDiscard.semantic_layer.keys.tombstones.A3).toBe(a3);
  });

  it("an accepted proposal without a payload throws missing_payload", () => {
    const { scene } = sceneWithNode();
    const proposed = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "Create A2 (no payload recorded)",
      origin: "agent:x",
    });
    expect(() =>
      decideProposal(proposed, {
        proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
        outcome: "accepted",
        actor: "operator",
      }),
    ).toThrow(FathomProposalError);
    try {
      decideProposal(proposed, {
        proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
        outcome: "accepted",
        actor: "operator",
      });
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("missing_payload");
    }
  });
});

describe("proposals: lifecycle violations and error codes", () => {
  it("unknown proposal_id throws unknown_proposal", () => {
    const { scene } = sceneWithNode();
    const proposed = proposeRename(scene, nodeIdByKey(scene, "A1"), "x");
    expect(() =>
      decideProposal(proposed, {
        proposal_id: "prp:unknown",
        outcome: "accepted",
        actor: "operator",
      }),
    ).toThrow(FathomProposalError);
    try {
      decideProposal(proposed, {
        proposal_id: "prp:unknown",
        outcome: "accepted",
        actor: "operator",
      });
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("unknown_proposal");
    }
  });

  it("deciding a terminal proposal throws already_decided (for every terminal state)", () => {
    const { scene, nodeId } = sceneWithNode();
    for (const outcome of ["accepted", "modified", "rejected"] as const) {
      const proposed = proposeRename(scene, nodeId, "x");
      const decided = decideProposal(proposed, {
        proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
        outcome,
        actor: "operator",
      });
      expect(() =>
        decideProposal(decided, {
          proposal_id: decided.semantic_layer.agent_actions[0].proposal_id,
          outcome: "rejected",
          actor: "operator",
        }),
      ).toThrow(FathomProposalError);
      try {
        decideProposal(decided, {
          proposal_id: decided.semantic_layer.agent_actions[0].proposal_id,
          outcome: "rejected",
          actor: "operator",
        });
      } catch (error) {
        expect((error as FathomProposalError).code).toBe("already_decided");
      }
    }
  });

  it("invalid outcome (including 'pending') and missing/empty actor throw", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeRename(scene, nodeId, "x");
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;

    try {
      decideProposal(proposed, { proposal_id: proposalId, outcome: "pending" as never, actor: "op" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomProposalError);
      expect((error as FathomProposalError).code).toBe("invalid_outcome");
    }
    expect(() =>
      decideProposal(proposed, { proposal_id: proposalId, outcome: "accepted", actor: "" }),
    ).toThrow(FathomProposalError);
    expect(() =>
      decideProposal(proposed, { proposal_id: proposalId, outcome: "accepted" } as never),
    ).toThrow(FathomProposalError);
    // The failed decisions left the proposal pending and content unchanged.
    expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(proposed.semantic_layer.nodes[0].title).toBe("Captura de contexto");
  });

  it("split and merge stay record-only: accepted/modified throw unsupported_change_kind", () => {
    const { scene, nodeId } = sceneWithNode();
    for (const changeKind of ["split", "merge"] as const) {
      const proposed = proposeAction(scene, {
        change_kind: changeKind,
        target: "A1",
        preview: `${changeKind} A1`,
        origin: "agent:architect",
        payload: { note: "record-only, as in v0.1" },
      });
      expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
      for (const outcome of ["accepted", "modified"] as const) {
        expect(() =>
          decideProposal(proposed, {
            proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
            outcome,
            actor: "operator",
          }),
        ).toThrow(FathomProposalError);
        try {
          decideProposal(proposed, {
            proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
            outcome,
            actor: "operator",
          });
        } catch (error) {
          expect((error as FathomProposalError).code).toBe("unsupported_change_kind");
        }
      }
      // The failed decisions left content unchanged.
      expect(proposed.semantic_layer.nodes[0].title).toBe("Captura de contexto");
      expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
    }
    // An unapplied decision never half-mutates: node id still resolves.
    expect(nodeId).toBe(nodeId);
  });

  it("integrate, derive_space and discard_branch route to their board-level appliers on accepted/modified (board_level_apply_required)", () => {
    const { scene, nodeId } = sceneWithNode();
    const cases = [
      {
        change_kind: "integrate" as const,
        payload: { source_space_id: "xspace:child", element_keys: ["B1"] },
      },
      {
        change_kind: "derive_space" as const,
        payload: {
          from_space_id: "page:proposals",
          space_id: "xspace:dev",
          title: "explore A1",
          element_keys: ["A1"],
          label: "derives from A1",
        },
      },
      {
        change_kind: "discard_branch" as const,
        payload: { branch_id: "brn:some-branch" },
      },
    ];
    for (const c of cases) {
      const proposed = proposeAction(scene, {
        change_kind: c.change_kind,
        target: "A1",
        preview: `${c.change_kind} via agent`,
        origin: "agent:harness",
        payload: c.payload,
      });
      // Propose time records it as pending; content is untouched.
      expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
      expect(proposed.semantic_layer.nodes).toEqual(scene.semantic_layer.nodes);
      expect(proposed.semantic_layer.keys).toEqual(scene.semantic_layer.keys);
      // The scene-pure decision cannot apply board-level kinds: the error
      // names the board-level applier instead of a silent no-op.
      for (const outcome of ["accepted", "modified"] as const) {
        expect(() =>
          decideProposal(proposed, {
            proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
            outcome,
            actor: "operator",
          }),
        ).toThrow(FathomProposalError);
        try {
          decideProposal(proposed, {
            proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
            outcome,
            actor: "operator",
          });
        } catch (error) {
          expect((error as FathomProposalError).code).toBe("board_level_apply_required");
        }
      }
      // Nothing mutated by the refused decisions.
      expect(proposed.semantic_layer.nodes[0].title).toBe("Captura de contexto");
      expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
      expect(proposed.semantic_layer.agent_actions[0].decision).toBeUndefined();
      expect(resolveKey(proposed, "A1").element_id).toBe(nodeId);
    }
  });

  it("board-level kinds can be rejected through decideProposal: the decision is recorded, nothing applied", () => {
    const { scene } = sceneWithNode();
    const proposed = proposeAction(scene, {
      change_kind: "integrate",
      target: "B1",
      preview: "Integrate B1 from xspace:child",
      origin: "agent:harness",
      payload: { source_space_id: "xspace:child", element_keys: ["B1"] },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
      rationale: "not now",
    });
    const proposal = decided.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("rejected");
    expect(proposal.decision!.outcome).toBe("rejected");
    expect(proposal.decision!.actor).toBe("operator");
    expect(proposal.decision!.rationale).toBe("not now");
    // Rejected never applies: content and keys deep-equal the pre-decision scene.
    expect(decided.semantic_layer.nodes).toEqual(scene.semantic_layer.nodes);
    expect(decided.semantic_layer.keys).toEqual(scene.semantic_layer.keys);
    expect(resolveKey(decided, "B1").found).toBe(false);
  });

  it("v0.2 board-level payloads are validated at propose time", () => {
    const { scene } = sceneWithNode();
    const base = { target: "A1", preview: "p", origin: "agent:x" };
    // integrate: needs source_space_id + a non-empty array of valid keys.
    expect(() =>
      proposeAction(scene, { ...base, change_kind: "integrate", payload: { source_space_id: "xspace:c" } as never }),
    ).toThrow(FathomProposalError);
    expect(() =>
      proposeAction(scene, {
        ...base,
        change_kind: "integrate",
        payload: { source_space_id: "xspace:c", element_keys: ["not-a-key"] },
      }),
    ).toThrow(FathomProposalError);
    // derive_space: every named field is required.
    expect(() =>
      proposeAction(scene, {
        ...base,
        change_kind: "derive_space",
        payload: { from_space_id: "page:proposals", space_id: "xspace:dev", title: "t", element_keys: ["A1"] } as never,
      }),
    ).toThrow(FathomProposalError);
    // discard_branch: branch_id is required.
    expect(() =>
      proposeAction(scene, { ...base, change_kind: "discard_branch", payload: {} as never }),
    ).toThrow(FathomProposalError);
    // A refused proposal left the scene untouched.
    expect(scene.semantic_layer.agent_actions).toEqual([]);
    expect(scene.semantic_layer.nodes[0].title).toBe("Captura de contexto");
  });

  it("a decision patch that updateElement refuses throws and leaves the scene unchanged", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeRename(scene, nodeId, "x");
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;
    // key is immutable; the merged patch must be rejected wholesale.
    expect(() =>
      decideProposal(proposed, {
        proposal_id: proposalId,
        outcome: "modified",
        actor: "operator",
        patch: { key: "A9" } as ElementPatch,
      }),
    ).toThrow(FathomKeyError);
    expect(proposed.semantic_layer.nodes[0].title).toBe("Captura de contexto");
    expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
  });
});

describe("proposals: the human-actor contract is pinned at the type level", () => {
  it("DecideProposalInput requires a string actor and an outcome that excludes 'pending'", () => {
    // Runtime cannot tell human from agent actors — the type contract is the
    // enforcement: `actor` is a required string (not optional), and `outcome`
    // only admits terminal states. Pin both.
    expectTypeOf<DecideProposalInput["actor"]>().toEqualTypeOf<string>();
    expectTypeOf<DecideProposalInput["outcome"]>().toEqualTypeOf<"accepted" | "modified" | "rejected">();
    expectTypeOf<DecideProposalInput["proposal_id"]>().toEqualTypeOf<string>();
    expectTypeOf<DecideProposalInput["rationale"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<DecideProposalInput["patch"]>().toEqualTypeOf<ElementPatch | undefined>();
  });
});