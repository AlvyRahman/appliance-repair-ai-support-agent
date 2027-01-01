import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

type RagEvalCase = {
  id: string;
  query: string;
  expectedEvidence: boolean;
  expectedSourceFile?: string;
  expectedSections?: string[];
  requiredFacts?: string[];
};

const EVALUATION_CASES: RagEvalCase[] = [
  {
    id: "current-diagnostic-and-labour-pricing",
    query: "What is the diagnostic visit fee and hourly labour rate?",
    expectedEvidence: true,
    expectedSourceFile: "DOMAIN_RULES.md",
    expectedSections: ["3.1 Current price list"],
    requiredFacts: ["Diagnostic visit", "79", "Labour per hour", "95"],
  },
  {
    id: "warranty-visit-fees",
    query: "For a warranty repair, do I pay diagnostic or travel fees?",
    expectedEvidence: true,
    expectedSourceFile: "DOMAIN_RULES.md",
    expectedSections: ["7. Warranty"],
    requiredFacts: ["no diagnostic fee", "no travel fee"],
  },
  {
    id: "service-area-boundaries",
    query: "Do you serve Dunmore or Ashby?",
    expectedEvidence: true,
    expectedSourceFile: "DOMAIN_RULES.md",
    expectedSections: ["2.3 Service areas"],
    requiredFacts: ["Dunmore", "Ashby", "No booking"],
  },
  {
    id: "expired-promotion",
    query: "Can I still use the SPRING15 promo code?",
    expectedEvidence: true,
    expectedSourceFile: "DOMAIN_RULES.md",
    expectedSections: ["3.3 Discounts"],
    requiredFacts: ["SPRING15", "expired"],
  },
  {
    id: "booking-information",
    query: "What phone number, address, appliance type, brand, and visit window do I need for a booking?",
    expectedEvidence: true,
    expectedSourceFile: "DOMAIN_RULES.md",
    expectedSections: ["4.3 Required booking information"],
    requiredFacts: ["Phone number", "Full address", "Appliance type", "Brand", "Preferred visit window"],
  },
  {
    id: "unrelated-question",
    query: "What is the best pizza dough recipe for a home oven?",
    expectedEvidence: false,
  },
];

async function main(): Promise<void> {
  const { searchKnowledgeChunks } = await import("../src/lib/rag/knowledge-service");
  const results = [];

  for (const testCase of EVALUATION_CASES) {
    const result = await searchKnowledgeChunks(testCase.query, { matchCount: 5 });
    const expectedSections = testCase.expectedSections ?? [];
    const foundSections = expectedSections.filter((expectedSection) =>
      result.chunks.some((chunk) =>
        chunk.sourceFile === testCase.expectedSourceFile &&
        chunk.section?.includes(expectedSection),
      ),
    );
    const combinedContent = result.chunks.map((chunk) => chunk.content.toLowerCase()).join("\n");
    const foundFacts = (testCase.requiredFacts ?? []).filter((fact) =>
      combinedContent.includes(fact.toLowerCase()),
    );
    const missingFacts = (testCase.requiredFacts ?? []).filter((fact) =>
      !foundFacts.includes(fact),
    );
    const passed = testCase.expectedEvidence
      ? result.status === "supported" &&
        foundSections.length === expectedSections.length &&
        missingFacts.length === 0
      : result.status === "no_evidence";

    console.log(`${passed ? "PASS" : "FAIL"} ${testCase.id}`);
    console.log(`  status: ${result.status}; returned chunks: ${result.chunks.length}`);
    if (expectedSections.length > 0) {
      console.log(`  expected sections: ${foundSections.length}/${expectedSections.length}`);
    }
    if ((testCase.requiredFacts?.length ?? 0) > 0) {
      console.log(`  expected facts: ${(testCase.requiredFacts?.length ?? 0) - missingFacts.length}/${testCase.requiredFacts?.length}`);
    }
    if (!passed) {
      if (missingFacts.length > 0) console.log(`  missing facts: ${missingFacts.join(", ")}`);
      for (const chunk of result.chunks) {
        console.log(`  retrieved: ${chunk.sourceFile} > ${chunk.section ?? "General"} (${chunk.similarity.toFixed(3)})`);
      }
    }
    results.push({
      passed,
      expectedEvidence: testCase.expectedEvidence,
      expectedSections,
      foundSections,
      requiredFacts: testCase.requiredFacts ?? [],
      foundFacts,
      result,
    });
  }

  const supportedResults = results.filter((result) => result.expectedEvidence);
  const expectedSectionsTotal = supportedResults.reduce(
    (total, result) => total + result.expectedSections.length,
    0,
  );
  const foundSectionsTotal = supportedResults.reduce(
    (total, result) => total + result.foundSections.length,
    0,
  );
  const expectedFactsTotal = supportedResults.reduce(
    (total, result) => total + result.requiredFacts.length,
    0,
  );
  const foundFactsTotal = supportedResults.reduce(
    (total, result) => total + result.foundFacts.length,
    0,
  );
  const hitAt5 = supportedResults.filter((result) => result.foundSections.length > 0).length;
  const noEvidenceResults = results.filter((result) => !result.expectedEvidence);
  const noEvidenceCorrect = noEvidenceResults.filter(
    (result) => result.result.status === "no_evidence",
  ).length;
  const passedCases = results.filter((result) => result.passed).length;
  const ratio = (value: number, total: number) => total === 0 ? "n/a" : `${((value / total) * 100).toFixed(1)}%`;

  console.log("\nRAG evaluation summary");
  console.log(`  passed cases: ${passedCases}/${results.length}`);
  console.log(`  expected-section recall@5: ${foundSectionsTotal}/${expectedSectionsTotal} (${ratio(foundSectionsTotal, expectedSectionsTotal)})`);
  console.log(`  expected-fact coverage: ${foundFactsTotal}/${expectedFactsTotal} (${ratio(foundFactsTotal, expectedFactsTotal)})`);
  console.log(`  supported-query hit@5: ${hitAt5}/${supportedResults.length} (${ratio(hitAt5, supportedResults.length)})`);
  console.log(`  no-evidence accuracy: ${noEvidenceCorrect}/${noEvidenceResults.length} (${ratio(noEvidenceCorrect, noEvidenceResults.length)})`);

  if (passedCases !== results.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("RAG evaluation failed:", error);
  process.exitCode = 1;
});
