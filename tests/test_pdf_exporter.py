import base64
import io
import os
import sys
import unittest

sys.dont_write_bytecode = True

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT_DIR)

import pymupdf  # noqa: E402
from PIL import Image  # noqa: E402
import pdf_exporter  # noqa: E402


def make_tiny_png_data_url(color=(40, 80, 120)) -> str:
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), color).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class TestPdfExporter(unittest.TestCase):
    def test_exports_reader_friendly_illustrated_pdf(self):
        session = {
            "worldTitle": "A green land",
            "startedAt": 1700000000000,
            "narrator": {"name": "Alexindrania Dorothea II", "actorName": "Alexindrania Dorothea II"},
            "tale": (
                "# Shadows Under the Pines\n\n"
                "Alexindrania lifted the **Sunforged Glaive** as rain hissed against the pine needles.\n\n"
                "With one decisive sweep, the ambush broke."
            ),
            "generatedImage": make_tiny_png_data_url((120, 60, 40)),
            "interactions": [
                {"sourceName": "Alexindrania Dorothea II", "targetName": "Goblin Scout"}
            ],
            "keyMoments": [
                {
                    "summary": "Alexindrania Dorothea II -> Goblin Scout: Sunforged Glaive [1d20 + 6 = 26 NAT 20!]",
                    "reasons": ["Critical hit"]
                }
            ],
            "homebrewItems": {
                "hb1": {
                    "name": "Sunforged Glaive",
                    "ownerName": "Alexindrania Dorothea II",
                    "description": "A warm bronze polearm whose blade glows like dawn light."
                }
            },
            "scenes": {
                "s1": {
                    "sceneName": "Pine Ambush",
                    "stats": {"coveragePercent": 42},
                    "imageDataUrl": make_tiny_png_data_url((20, 60, 30))
                }
            }
        }

        res = pdf_exporter.export_session_pdf(session)
        self.assertTrue(res["ok"])
        self.assertEqual(res["filename"], "Shadows_Under_the_Pines.pdf")
        self.assertGreaterEqual(res["pages"], 1)
        self.assertTrue(res["pdfDataUrl"].startswith("data:application/pdf;base64,"))

        pdf_bytes = base64.b64decode(res["pdfDataUrl"].split(",", 1)[1])
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        full_text = "\n".join(page.get_text() for page in doc)
        total_images = sum(len(page.get_images()) for page in doc)
        doc.close()

        self.assertIn("Shadows Under the Pines", full_text)
        self.assertIn("Alexindrania Dorothea II", full_text)
        self.assertIn("Sunforged Glaive", full_text)
        self.assertIn("Pine Ambush", full_text)
        # Raw dice formula clutter stripped from reader key turning points
        self.assertNotIn("1d20 + 6", full_text)
        self.assertEqual(total_images, 2)


if __name__ == "__main__":
    unittest.main()
