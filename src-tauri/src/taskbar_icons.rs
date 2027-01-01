//! Icons for the taskbar preview buttons (taskbar.rs).
//!
//! Windows wants a bitmap per button, in the size of the monitor's scaling and
//! in a color that stands out on the taskbar. They are drawn here from the same
//! outlines as the player bar's icons (src/icons/index.ts).

/// Side of the grid the outlines are drawn on, as in the interface's icons.
const GRID: f32 = 24.0;
/// Samples per pixel and axis, to smooth the edges.
const SAMPLES: u32 = 4;
/// Half the line width of an icon drawn in lines.
const HALF_STROKE: f32 = 1.0;
const ARC_STEPS: u32 = 24;
/// How strong an icon is that stands for something switched off.
const OFF_OPACITY: f32 = 0.45;

type Point = (f32, f32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Glyph {
    Like,
    Liked,
    Previous,
    Play,
    Pause,
    Next,
    RepeatOff,
    RepeatAll,
    RepeatOne,
}

impl Glyph {
    pub const ALL: [Glyph; 9] = [
        Glyph::Like,
        Glyph::Liked,
        Glyph::Previous,
        Glyph::Play,
        Glyph::Pause,
        Glyph::Next,
        Glyph::RepeatOff,
        Glyph::RepeatAll,
        Glyph::RepeatOne,
    ];

    fn outlines(self) -> Vec<Vec<Point>> {
        match self {
            Glyph::Like | Glyph::Liked => vec![heart()],
            Glyph::Previous => vec![
                vec![(19.0, 20.0), (9.0, 12.0), (19.0, 4.0)],
                bar(4.0, 5.0, 2.0, 14.0),
            ],
            Glyph::Play => vec![vec![(5.0, 3.0), (19.0, 12.0), (5.0, 21.0)]],
            Glyph::Pause => vec![bar(6.0, 4.0, 4.0, 16.0), bar(14.0, 4.0, 4.0, 16.0)],
            Glyph::Next => vec![
                vec![(5.0, 4.0), (15.0, 12.0), (5.0, 20.0)],
                bar(18.0, 5.0, 2.0, 14.0),
            ],
            Glyph::RepeatOff | Glyph::RepeatAll => repeat_arrows(),
            Glyph::RepeatOne => {
                let mut lines = repeat_arrows();
                lines.push(vec![(10.5, 10.0), (12.0, 8.75), (12.0, 15.25)]);
                lines
            }
        }
    }

    fn opacity(self) -> f32 {
        match self {
            Glyph::RepeatOff => OFF_OPACITY,
            _ => 1.0,
        }
    }

    fn covers(self, outlines: &[Vec<Point>], point: Point) -> bool {
        outlines.iter().any(|outline| match self {
            Glyph::Like | Glyph::RepeatOff | Glyph::RepeatAll | Glyph::RepeatOne => {
                near_line(outline, point)
            }
            // As wide as the empty heart, so liking a song does not shrink it.
            Glyph::Liked => is_inside(outline, point) || near_line(outline, point),
            _ => is_inside(outline, point),
        })
    }
}

/// Draws a `size` by `size` icon as rows of BGRA pixels, top row first.
pub fn draw(glyph: Glyph, size: u32, [red, green, blue]: [u8; 3]) -> Vec<u8> {
    let outlines = glyph.outlines();
    let step = GRID / (size * SAMPLES) as f32;
    let mut pixels = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        for x in 0..size {
            let covered = (0..SAMPLES * SAMPLES)
                .filter(|sample| {
                    let column = x * SAMPLES + sample % SAMPLES;
                    let row = y * SAMPLES + sample / SAMPLES;
                    let point = ((column as f32 + 0.5) * step, (row as f32 + 0.5) * step);
                    glyph.covers(&outlines, point)
                })
                .count() as u32;
            let alpha = (covered * 255 / (SAMPLES * SAMPLES)) as f32 * glyph.opacity();
            pixels.extend_from_slice(&[blue, green, red, alpha as u8]);
        }
    }
    pixels
}

fn bar(x: f32, y: f32, width: f32, height: f32) -> Vec<Point> {
    vec![
        (x, y),
        (x + width, y),
        (x + width, y + height),
        (x, y + height),
    ]
}

/// Two half circles on top of a square standing on its corner.
fn heart() -> Vec<Point> {
    const RADIUS: f32 = 5.5;
    let tip = (12.0, 21.23);
    let mut outline = vec![tip];
    outline.extend(arc((7.05, 8.5), RADIUS, 135.0, 180.0));
    outline.extend(arc((16.95, 8.5), RADIUS, 225.0, 180.0));
    outline.push(tip);
    outline
}

/// Two arrows chasing each other around a rounded rectangle.
fn repeat_arrows() -> Vec<Vec<Point>> {
    let mut over = vec![(3.0, 11.0)];
    over.extend(arc((7.0, 9.0), 4.0, 180.0, 90.0));
    over.push((21.0, 5.0));
    let mut under = vec![(21.0, 13.0)];
    under.extend(arc((17.0, 15.0), 4.0, 0.0, 90.0));
    under.push((3.0, 19.0));
    vec![
        over,
        vec![(17.0, 1.0), (21.0, 5.0), (17.0, 9.0)],
        under,
        vec![(7.0, 23.0), (3.0, 19.0), (7.0, 15.0)],
    ]
}

/// Clockwise from `start`, in degrees from the right.
fn arc((x, y): Point, radius: f32, start: f32, sweep: f32) -> impl Iterator<Item = Point> {
    (0..=ARC_STEPS).map(move |step| {
        let angle = start + sweep * step as f32 / ARC_STEPS as f32;
        let (sin, cos) = angle.to_radians().sin_cos();
        (x + radius * cos, y + radius * sin)
    })
}

/// The sides of a closed shape.
fn edges(outline: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    let following = outline.iter().cycle().skip(1);
    outline.iter().copied().zip(following.copied())
}

/// Even-odd rule: a ray from a point inside crosses the outline an odd number of times.
fn is_inside(outline: &[Point], (x, y): Point) -> bool {
    edges(outline)
        .filter(|&((ax, ay), (bx, by))| {
            (ay > y) != (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax
        })
        .count()
        % 2
        == 1
}

fn near_line(line: &[Point], (x, y): Point) -> bool {
    line.windows(2).any(|ends| {
        let ((ax, ay), (bx, by)) = (ends[0], ends[1]);
        let (dx, dy) = (bx - ax, by - ay);
        let along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy).max(f32::EPSILON);
        let along = along.clamp(0.0, 1.0);
        (x - ax - along * dx).hypot(y - ay - along * dy) <= HALF_STROKE
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [u8; 3] = [255, 255, 255];
    const SIZE: u32 = 24;

    fn alpha(pixels: &[u8], x: u32, y: u32) -> u8 {
        pixels[((y * SIZE + x) * 4 + 3) as usize]
    }

    #[test]
    fn draws_the_requested_size_in_the_requested_color() {
        for size in [16, 20, 24, 32] {
            let pixels = draw(Glyph::Play, size, [1, 2, 3]);
            assert_eq!(pixels.len(), (size * size * 4) as usize);
            assert!(pixels.chunks(4).all(|pixel| pixel[..3] == [3, 2, 1]));
        }
    }

    #[test]
    fn only_a_liked_song_has_a_filled_heart() {
        let like = draw(Glyph::Like, SIZE, WHITE);
        let liked = draw(Glyph::Liked, SIZE, WHITE);
        assert_eq!(alpha(&like, 12, 12), 0);
        assert_eq!(alpha(&liked, 12, 12), 255);
        // Outside the filled heart the empty one has nothing either.
        for (empty, filled) in like.chunks(4).zip(liked.chunks(4)) {
            assert!(empty[3] <= filled[3]);
        }
    }

    #[test]
    fn previous_mirrors_next() {
        let previous = draw(Glyph::Previous, SIZE, WHITE);
        let next = draw(Glyph::Next, SIZE, WHITE);
        for y in 0..SIZE {
            for x in 0..SIZE {
                assert_eq!(alpha(&previous, x, y), alpha(&next, SIZE - 1 - x, y));
            }
        }
    }

    #[test]
    fn each_repeat_mode_looks_different() {
        let off = draw(Glyph::RepeatOff, SIZE, WHITE);
        let all = draw(Glyph::RepeatAll, SIZE, WHITE);
        let one = draw(Glyph::RepeatOne, SIZE, WHITE);
        // On the line along the top, which all three have.
        assert!(alpha(&off, 12, 4) < alpha(&all, 12, 4));
        assert_eq!(alpha(&one, 12, 4), alpha(&all, 12, 4));
        // In the middle, where only repeat one has its "1".
        assert_eq!(alpha(&all, 11, 12), 0);
        assert_eq!(alpha(&one, 11, 12), 255);
    }

    #[test]
    fn every_icon_is_visible_and_stays_clear_of_the_corners() {
        for glyph in Glyph::ALL {
            let pixels = draw(glyph, SIZE, WHITE);
            let strongest = (255.0 * glyph.opacity()) as u8;
            assert!(
                pixels.chunks(4).any(|pixel| pixel[3] == strongest),
                "{glyph:?}"
            );
            for (x, y) in [(0, 0), (23, 0), (0, 23), (23, 23)] {
                assert_eq!(alpha(&pixels, x, y), 0, "{glyph:?}");
            }
        }
    }
}
