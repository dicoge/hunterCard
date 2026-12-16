import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.IIOImage;

/** Reproduce the clear positive photo crop without artificial pixels, borders or text. */
public class PrepareActualCard {
  public static void main(String[] args) throws Exception {
    BufferedImage original = ImageIO.read(new File(args[0]));
    if (original == null || original.getWidth() != 1080 || original.getHeight() != 1080) {
      throw new IllegalArgumentException("Unexpected authentic-photo dimensions");
    }
    BufferedImage card = original.getSubimage(160, 55, 760, 850);
    var writer = ImageIO.getImageWritersByFormatName("jpeg").next();
    try (var output = ImageIO.createImageOutputStream(new File(args[1]))) {
      var opts = writer.getDefaultWriteParam();
      opts.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
      opts.setCompressionQuality(0.86f);
      writer.setOutput(output);
      writer.write(null, new IIOImage(card, null, null), opts);
    } finally { writer.dispose(); }
  }
}
