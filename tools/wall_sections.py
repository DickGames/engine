"""Author closed, permanent wall bases and removable tops in metre coordinates."""

def split_span(center_y, height, base_height):
    if not 0 < base_height < height:
        raise ValueError("wall base must fit inside span")
    bottom = center_y - height / 2
    return ((bottom + base_height / 2, base_height),
            (center_y + base_height / 2, height - base_height))
