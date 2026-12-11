import os
import sys
import unittest

sys.dont_write_bytecode = True

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT_DIR)

import ingest_phb  # noqa: E402
import rag  # noqa: E402


class TestRagSystem(unittest.TestCase):
    def test_anyflip_parser_cleans_pages(self):
        sample_js = 'var textForPages = ["", "COMBAT   RULES\\n   Opportunity Attacks"];'
        pages = ingest_phb.parse_anyflip_search_config(sample_js)
        self.assertEqual(len(pages), 2)
        cleaned = ingest_phb.clean_anyflip_page_text(pages[1])
        self.assertIn("COMBAT | RULES", cleaned)
        self.assertIn("Opportunity Attacks", cleaned)

    def test_phb_and_homebrew_dual_source_formulation(self):
        homebrew_items = {
            "hb_sunblade": {
                "name": "Sunforged Glaive of Ash",
                "type": "weapon",
                "rarity": "rare",
                "ownerName": "Alexindrania Dorothea II",
                "mechanics": "Dmg: 1d10 slashing + 1d6 radiant | Reach: 10 ft",
                "description": "Emits bright sunlight in 15 ft and burns undead on a hit."
            }
        }
        session_context = (
            "[18:00:01] Alexindrania Dorothea II -> Goblin Boss: Sunforged Glaive of Ash (1d20+6=21, 14 dmg)\n"
            "[18:00:12] Goblin Boss tried to flee without Disengage and provoked an Opportunity Attack."
        )

        res = rag.formulate_chat(
            query="How do Sunforged Glaive of Ash and Opportunity Attack resolve in this fight?",
            session_context=session_context,
            homebrew_items=homebrew_items,
            top_k=6,
        )

        self.assertTrue(res["ok"])
        self.assertGreater(res["totalIndexedChunks"], 100)
        self.assertGreaterEqual(res["homebrewCount"], 1)
        self.assertGreaterEqual(res["phbCount"], 1)
        self.assertIn("Sunforged Glaive of Ash", res["truthContext"])
        self.assertIn("OPPORTUNITY ATTACKS", res["truthContext"].upper())
        self.assertIn("Matched Homebrew Truth", res["answer"])


if __name__ == "__main__":
    unittest.main()
