import sys
from pathlib import Path
from rembg import remove, new_session
from PIL import Image

# --- НАСТРОЙКИ ---
INPUT_DIR = "fish-images-full"     # Папка с исходными картинками
OUTPUT_DIR = "fish-sprites"   # Папка для готовых спрайтов
MODEL_NAME = "birefnet-general"    # Лучшая модель для 2D-арта и удаления свечения
PADDING = 4                   # Отступ в пикселях вокруг спрайта (чтобы края не слипались в движке)
ALPHA_THRESHOLD = 15          # Порог прозрачности (0-255): игнорирует случайные полупрозрачные пиксели-пылинки при обрезке
# -----------------

def crop_to_sprite(img: Image.Image, padding: int = 4, alpha_threshold: int = 15) -> Image.Image:
    # Убеждаемся, что изображение в формате RGBA
    img = img.convert("RGBA")
    
    # Берем альфа-канал (прозрачность) и отсекаем еле заметный шум (< alpha_threshold),
    # чтобы случайный полупрозрачный пиксель в углу не мешал обрезке
    alpha = img.getchannel("A")
    clean_alpha = alpha.point(lambda p: 255 if p > alpha_threshold else 0)
    
    # Находим границы непрозрачного объекта (left, upper, right, lower)
    bbox = clean_alpha.getbbox()
    
    # Если картинка вдруг оказалась полностью пустой, возвращаем как есть
    if not bbox:
        return img
        
    # Обрезаем строго по границам рыбы
    cropped = img.crop(bbox)
    
    # Если отступ не нужен, сразу возвращаем
    if padding <= 0:
        return cropped
        
    # Добавляем аккуратный прозрачный отступ (padding) со всех сторон
    new_width = cropped.width + padding * 2
    new_height = cropped.height + padding * 2
    sprite = Image.new("RGBA", (new_width, new_height), (0, 0, 0, 0))
    sprite.paste(cropped, (padding, padding))
    
    return sprite

def process_folder(paths=None):
    input_path = Path(INPUT_DIR)
    output_path = Path(OUTPUT_DIR)
    output_path.mkdir(parents=True, exist_ok=True)

    valid_extensions = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}

    if paths:
        # Аргументы: обрабатываем только эти файлы
        files = [Path(p) for p in paths]
        missing = [str(f) for f in files if not f.is_file()]
        if missing:
            print("Файл не найден: " + ", ".join(missing))
            return
    else:
        # Без аргументов: вся папка, как раньше
        files = [f for f in input_path.iterdir() if f.is_file() and f.suffix.lower() in valid_extensions]

    if not files:
        print(f"В папке '{INPUT_DIR}' не найдено изображений.")
        return

    print(f"Найдено изображений: {len(files)}. Загрузка модели '{MODEL_NAME}'...")
    session = new_session(MODEL_NAME)

    for index, file_path in enumerate(files, start=1):
        out_file = output_path / f"{file_path.stem}.webp"
        print(f"[{index}/{len(files)}] Создание спрайта: {file_path.name} -> {out_file.name}")

        try:
            with Image.open(file_path) as img:
                # 1. Удаляем фон и свечение
                no_bg = remove(
    				img,
    				session=session,
    				alpha_matting=True,
    				alpha_matting_foreground_threshold=240,
    				alpha_matting_background_threshold=10,
    				alpha_matting_erode_size=5,
				)
                # 2. Обрезаем пустоту и делаем компактный спрайт
                sprite = crop_to_sprite(no_bg, padding=PADDING, alpha_threshold=ALPHA_THRESHOLD)
                sprite.save(out_file, format="WEBP", lossless=True, method=6)
        except Exception as e:
            print(f"Ошибка при обработке {file_path.name}: {e}")

    print(f"\nГотово! Спрайты сохранены в папку: {OUTPUT_DIR}")

if __name__ == "__main__":
    # python make_sprites.py                — вся папка INPUT_DIR
    # python make_sprites.py one.webp       — только указанные файлы
    process_folder(sys.argv[1:])
