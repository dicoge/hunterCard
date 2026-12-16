import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

/** Adds colored finder borders outside the real exposure so the QA picker never chooses by position. */
public class PrepareActualCard {
  public static void main(String[] args) throws Exception {
    BufferedImage original = ImageIO.read(new File(args[0]));
    if (original == null || original.getWidth() != 1080 || original.getHeight() != 1080) {
      throw new IllegalArgumentException("Unexpected authentic-photo dimensions");
    }
    BufferedImage canvas = new BufferedImage(1080, 1080, BufferedImage.TYPE_INT_RGB);
    Graphics2D g = canvas.createGraphics();
    try {
      g.setColor(new Color(235, 16, 158));
      g.fillRect(0, 0, 1080, 1080);
      // Preserve every card pixel, including the tiny authentic footer. No synthetic card text.
      g.drawImage(original, 160, 115, 920, 965, 160, 55, 920, 905, null);
    } finally { g.dispose(); }
    if (!ImageIO.write(canvas, "jpg", new File(args[1]))) throw new IllegalStateException("JPEG writer missing");
  }
}
